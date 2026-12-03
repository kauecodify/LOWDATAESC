/**
 * Validacao ponta a ponta da whitelabel AGU (mesmo estilo de
 * whitelabels/INMETRO/tests e NEMOTRON/tests: node:assert + check +
 * relogio fixo, sem rede e sem float monetario).
 *
 * Cobre: manifesto de soberania (air-gap, WORM, HSM FIPS 140-3, LGPD, RPO 0),
 * RBAC, cruzamento divida publica x reforma fiscal (EC 132), camada de escrow
 * segregada (Camada 6, trilha WORM encadeada), pools com accrual diario
 * deterministico (anti-replay), plano de capacidade Sapiens, failover
 * multi-site (RPO 0) e a motorizacao de controle (despacho + auditoria).
 *
 * Execucao: npm run test:agu
 */

import * as assert from 'node:assert';
import { AguControlPlane } from '../control/control-plane';
import { FailoverController, FailoverGuardError, SiteHealth } from '../control/failover';
import { crossDebtFiscal, DebtFiscalCrossError, DebtFiscalCrossInput } from '../engines/debt-fiscal-cross';
import { planSapiensCapacity, CapacityPlanningError } from '../engines/sapiens-capacity';
import { EscrowIntegrityError, SovereignEscrowLayer, escrowAccountOf } from '../escrow/sovereign-escrow';
import { PoolSovereigntyError, SovereignPoolLayer } from '../escrow/sovereign-pool';
import { AguTenantRegistry, assertAllowed, assertSovereignBaseline, isAllowed, RbacDeniedError } from '../registry/rbac';
import { AguRole, SovereigntyViolationError } from '../registry/types';
import { WHITELABEL_TENANT, WhitelabelTenant } from '../../../dividapublica/whitelabel/b2g-operations';

let passed = 0;
let failed = 0;

function check(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log('  [OK] ' + name);
  } catch (err) {
    failed++;
    console.error('[FALHA] ' + name + ' -> ' + ((err as Error).message || String(err)));
  }
}

const NOW = '2026-12-01T12:00:00.000Z';
const clock = () => NOW;

const AGU_B2G_TENANT: WhitelabelTenant = {
  ...WHITELABEL_TENANT,
  tenantId: 'GOV-BR-AGU-01',
  displayName: 'AGU - tenant B2G whitelabel LOWDATAESC',
  allowedOperations: ['SPLIT_D0_AMORTIZACAO_LFT', 'BAIXA_FRACAO_TITULO', 'LIQUIDACAO_SELIC_D0'],
  bondsWhitelist: ['BRSTNCLF1RC4'],
};

const SPLIT_POLICY = {
  netReceiverBps: 4000,
  taxSplitBps: 3000,
  debtAmortizationEscrowBps: 2500,
  infraAuditFeeBps: 500,
};

const CROSS_INPUT: DebtFiscalCrossInput = {
  tenantSlug: 'agu-dr-stn',
  b2gTenant: AGU_B2G_TENANT,
  operationId: 'SPLIT_D0_AMORTIZACAO_LFT',
  startYear: 2026,
  years: 8,
  annualGrowthBps: 300,
  impostoSeletivoBps: 0,
  initialBaseCents: '1000000000000', // R$ 10 bi por ano de base de split payment
  initialDebtStockCents: '600000000000000', // R$ 6 tri de estoque
  bondIsin: 'BRSTNCLF1RC4',
  splitPolicy: SPLIT_POLICY,
};

console.log('== whitelabel AGU: manifesto e soberania ==');

let registry: AguTenantRegistry;
check('registry: 3 tenants AGU carregados com hash SHA-256 do manifesto', () => {
  registry = AguTenantRegistry.fromDisk();
  assert.strictEqual(registry.size, 3);
  assert.match(registry.configHash, /^[0-9a-f]{64}$/);
  assert.deepStrictEqual(
    registry.list().map((t) => t.slug).sort(),
    ['agu-dados-sigilosos', 'agu-dr-stn', 'agu-sapiens'],
  );
});

check('manifesto: sites multi-site com RPO 0 no primario e vault air-gapped', () => {
  const manifest = registry.manifest;
  assert.strictEqual(manifest.sovereignty.airGapped, true);
  assert.strictEqual(manifest.sovereignty.foreignCloudDependency, 'NONE');
  assert.strictEqual(manifest.sites.length, 3);
  const primary = manifest.sites.find((s) => s.role === 'PRIMARY')!;
  assert.strictEqual(primary.rpoTargetSeconds, 0);
  const vault = manifest.sites.find((s) => s.role === 'VAULT')!;
  assert.match(vault.id, /AIRGAP/);
  assert.strictEqual(manifest.capacity.documentsTotal, 2_000_000_000);
  assert.strictEqual(manifest.capacity.dailyIntimations, 110_000);
  assert.strictEqual(manifest.capacity.activeUsers, 100_000);
});

check('baseline soberano: air-gap, WORM Object Lock, HSM FIPS 140-3, LGPD, zona IA sem egress', () => {
  assertSovereignBaseline(registry.manifest);
});

check('baseline fail-closed: desvio de air-gap ou de custodia de chaves bloqueia o cenario', () => {
  const broken = JSON.parse(JSON.stringify(registry.manifest)) as typeof registry.manifest;
  broken.sovereignty.airGapped = false;
  broken.sovereignty.foreignCloudDependency = 'US_BIG_TECH';
  assert.throws(() => assertSovereignBaseline(broken), SovereigntyViolationError);
  const brokenKeys = JSON.parse(JSON.stringify(registry.manifest)) as typeof registry.manifest;
  brokenKeys.sovereignty.hsm.keyCustody = 'COMPARTILHADA';
  assert.throws(() => assertSovereignBaseline(brokenKeys), SovereigntyViolationError);
  const brokenWorm = JSON.parse(JSON.stringify(registry.manifest)) as typeof registry.manifest;
  brokenWorm.sovereignty.worm.retentionYears = 2;
  assert.throws(() => assertSovereignBaseline(brokenWorm), SovereigntyViolationError);
});

check('RBAC: consultor somente leitura e auditoria sem poder de motorizar cenario', () => {
  assert.strictEqual(isAllowed('CONSULTOR_READONLY', 'audit:read'), true);
  assert.strictEqual(isAllowed('CONSULTOR_READONLY', 'cross:simulate'), false);
  assert.strictEqual(isAllowed('OPERADOR_TI_SOVERAO', 'site:failover'), true);
  assert.strictEqual(isAllowed('OPERADOR_TI_SOVERAO', 'cross:simulate'), false);
  assert.throws(() => assertAllowed('agu-sapiens', 'CONSULTOR_READONLY', 'cross:simulate'), RbacDeniedError);
});

console.log('== cruzamento divida publica x reforma fiscal (EC 132) ==');

let cross: ReturnType<typeof crossDebtFiscal>;
check('cross 2026-2033: trajetoria deterministica com conservacao exata do estoque', () => {
  cross = crossDebtFiscal(CROSS_INPUT);
  assert.strictEqual(cross.horizonYears.length, 8);
  assert.deepStrictEqual(cross.horizonYears, [2026, 2027, 2028, 2029, 2030, 2031, 2032, 2033]);
  assert.strictEqual(cross.totals.conservationExact, true);
  const initial = BigInt(cross.totals.initialDebtStockCents);
  const final = BigInt(cross.totals.finalDebtStockCents);
  const amortized = BigInt(cross.totals.totalAmortizedCents);
  assert.strictEqual(initial - amortized, final);
  assert.ok(BigInt(cross.totals.totalEscrowCapturedCents) >= amortized, 'escrow capturado >= amortizado (dust do ultimo ano)');
  assert.ok(cross.totals.debtReductionBps > 0);
});

check('cross: fases da reforma fiscal corretas (ano-teste 2026, CBS plena 2027, IBS integral 2033)', () => {
  assert.strictEqual(cross.perYear[0].phase, 'ANO_TESTE_2026');
  assert.strictEqual(cross.perYear[0].cbsBps, 90);
  assert.strictEqual(cross.perYear[0].ibsBps, 10);
  assert.strictEqual(cross.perYear[1].phase, 'CBS_PLENA_2027');
  assert.strictEqual(cross.perYear[1].cbsBps, 880);
  assert.strictEqual(cross.perYear[7].phase, 'IBS_INTEGRAL_2033');
  assert.strictEqual(cross.perYear[7].ibsBps, 1770);
  assert.strictEqual(cross.perYear[7].icmsIssBps, 0);
  assert.strictEqual(cross.reformaFiscal.legacyIcmsIssExtinguishedYear, 2033);
});

check('cross: alocacao do split soma exatamente a base (exactMatch) em todos os anos', () => {
  for (const year of cross.perYear) {
    const sum =
      BigInt(year.netReceiverCents) +
      BigInt(year.taxSplitCents) +
      BigInt(year.debtAmortizationEscrowCents) +
      BigInt(year.infraAuditFeeCents);
    assert.strictEqual(sum, BigInt(year.grossSplitCents), 'ano ' + year.year);
    assert.strictEqual(year.exactMatch, true);
  }
});

check('cross: base cresce a 300 bps a.a. sem float (recorrencia inteira em centavos)', () => {
  const b0 = BigInt(cross.perYear[0].baseCents);
  const b1 = BigInt(cross.perYear[1].baseCents);
  assert.strictEqual(b1, b0 + (b0 * 300n) / 10_000n);
});

check('cross: determinismo - mesma entrada produz mesmo evidenceHash', () => {
  const again = crossDebtFiscal(CROSS_INPUT);
  assert.strictEqual(again.evidenceHash, cross.evidenceHash);
  assert.strictEqual(again.totals.totalAmortizedCents, cross.totals.totalAmortizedCents);
});

check('cross: travas - titulo fora da whitelist, politica invalida e ano anterior a 2026', () => {
  assert.throws(
    () => crossDebtFiscal({ ...CROSS_INPUT, bondIsin: 'BRXXXCLF1XXX' }),
    /WHITELIST_DENIED/,
  );
  assert.throws(
    () => crossDebtFiscal({ ...CROSS_INPUT, splitPolicy: { ...SPLIT_POLICY, netReceiverBps: 4100 } }),
    (err: unknown) => err instanceof DebtFiscalCrossError && err.code === 'INVALID_POLICY',
  );
  assert.throws(
    () => crossDebtFiscal({ ...CROSS_INPUT, startYear: 2025 }),
    (err: unknown) => err instanceof DebtFiscalCrossError && err.code === 'INVALID_YEAR',
  );
  assert.throws(
    () => crossDebtFiscal({ ...CROSS_INPUT, operationId: 'RECOMPRA_COMPROMISSADA_LFT' }),
    /WHITELIST_DENIED/,
  );
});

console.log('== camada de escrow segregada (Camada 6, WORM) ==');

let escrow: SovereignEscrowLayer;
check('escrow: roteamento da alocacao anual em contas segregadas sem criacao de centavos', () => {
  escrow = new SovereignEscrowLayer(clock);
  const routed = escrow.routeYearAllocation('agu-dr-stn', cross.perYear[0]);
  assert.strictEqual(routed.length, 4);
  const amortAccount = escrowAccountOf('agu-dr-stn', 'DEBT_AMORTIZATION_ESCROW');
  assert.strictEqual(escrow.balanceOf(amortAccount), cross.perYear[0].debtAmortizationEscrowCents);
  assert.strictEqual(escrow.purposeOf(amortAccount), 'DEBT_AMORTIZATION_ESCROW');
  const status = escrow.verify();
  assert.strictEqual(status.valid, true);
  assert.strictEqual(status.conservationExact, true);
});

check('escrow: trilha WORM encadeada - recomputacao cega valida e conta inexistente falha', () => {
  const status = escrow.verify();
  assert.match(status.headHash, /^[0-9a-f]{64}$/);
  assert.throws(() => escrow.balanceOf('escrow:agu-dr-stn:INEXISTENTE'), EscrowIntegrityError);
  assert.throws(
    () => escrow.debit(escrowAccountOf('agu-dr-stn', 'NET_RECEIVER'), '999999999999', 'saque acima do saldo'),
    (err: unknown) => (err as EscrowIntegrityError).code === 'ESCROW_BALANCE',
  );
});

check('escrow: proof of reserves deterministico e imutavel', () => {
  const proof1 = escrow.proofOfReserves();
  const proof2 = escrow.proofOfReserves();
  assert.strictEqual(proof1, proof2);
  assert.match(proof1, /^[0-9a-f]{64}$/);
});

console.log('== pools soberanos (accrual diario deterministico) ==');

let pools: SovereignPoolLayer;
check('pool: funding a partir do escrow, accrual bps e conservacao por pool', () => {
  pools = new SovereignPoolLayer();
  pools.createPool({
    poolId: 'POOL-AGU-AMORT-LFT',
    purpose: 'AMORTIZACAO_DIVIDA_LFT',
    dailyRateBps: 2,
    targetEscrowAccount: escrowAccountOf('agu-dr-stn', 'DEBT_AMORTIZATION_ESCROW'),
  });
  const escrowAux = new SovereignEscrowLayer(clock);
  const account = escrowAccountOf('agu-dr-stn', 'DEBT_AMORTIZATION_ESCROW');
  escrowAux.openAccount(account, 'DEBT_AMORTIZATION_ESCROW');
  escrowAux.credit(account, '1000000000', 'alocacao anual do split');
  pools.fundFromEscrow(escrowAux, account, 'POOL-AGU-AMORT-LFT', '1000000000', 'consolidacao diaria');
  const s0 = pools.snapshot('POOL-AGU-AMORT-LFT');
  assert.strictEqual(s0.balanceCents, '1000000000');
  const settlement = pools.settleDaily('POOL-AGU-AMORT-LFT', 0);
  assert.strictEqual(settlement.yieldCents, '200000'); // 1e9 * 2 bps / 10000
  assert.strictEqual(settlement.poolBalanceCents, '1000200000');
  const s1 = pools.snapshot('POOL-AGU-AMORT-LFT');
  assert.strictEqual(s1.conservationExact, true);
  assert.strictEqual(s1.settledDays, 1);
  assert.strictEqual(pools.verify().valid, true);
});

check('pool: anti-replay de dayIndex e saida exclusiva para escrow-alvo', () => {
  assert.throws(
    () => pools.settleDaily('POOL-AGU-AMORT-LFT', 0),
    (err: unknown) => err instanceof PoolSovereigntyError && err.code === 'DAY_REPLAY',
  );
  pools.settleDaily('POOL-AGU-AMORT-LFT', 1);
  const escrowAux = new SovereignEscrowLayer(clock);
  const target = escrowAccountOf('agu-dr-stn', 'DEBT_AMORTIZATION_ESCROW');
  escrowAux.openAccount(target, 'DEBT_AMORTIZATION_ESCROW');
  pools.amortizeToEscrow(escrowAux, 'POOL-AGU-AMORT-LFT', '500000000', 'liquidacao de amortizacao D-0');
  const snapshot = pools.snapshot('POOL-AGU-AMORT-LFT');
  assert.strictEqual(snapshot.amortizedTotalCents, '500000000');
  assert.strictEqual(escrowAux.balanceOf(target), '500000000');
  assert.strictEqual(pools.verify().valid, true);
  assert.throws(
    () => pools.amortizeToEscrow(escrowAux, 'POOL-AGU-AMORT-LFT', '999999999999', 'saida acima do saldo'),
    PoolSovereigntyError,
  );
});

console.log('== planejamento de capacidade Sapiens ==');

const CAPACITY_INPUT = {
  tenantSlug: 'agu-sapiens',
  documentsTotal: 2_000_000_000,
  avgDocumentKb: 512,
  replicationFactor: 3,
  annualGrowthPct: 18,
  wormRetentionYears: 7,
  wormStagingOverheadBps: 2000,
  osdUsableTbPerNode: 512,
  activeUsers: 100_000,
  concurrentSessionsPct: 40,
  sessionsPerCore: 250,
  coresPerAppNode: 64,
  dailyIntimations: 110_000,
  peakFactorPct: 800,
  llmTokensPerDay: 5_000_000_000,
  llmTokensPerGpuNodeDay: 2_000_000_000,
  airGapped: true,
};

let capacity: ReturnType<typeof planSapiensCapacity>;
check('capacidade: dimensionamento deterministico para 2 bi de documentos e 110k intima/dia', () => {
  capacity = planSapiensCapacity(CAPACITY_INPUT);
  assert.strictEqual(capacity.storage.replicatedRawTb > capacity.storage.logicalTb * 3, true);
  const logicalTbExact = (2_000_000_000 * 512) / 1024 ** 3;
  assert.strictEqual(capacity.storage.wormVaultTb, Math.round(logicalTbExact * 7 * 100) / 100);
  assert.ok(capacity.storage.osdNodesRequired >= 6);
  assert.strictEqual(capacity.application.concurrentSessions, 40_000);
  assert.strictEqual(capacity.ai.inferenceGpuNodesRequired, 3);
  assert.strictEqual(capacity.ai.inferenceMode, 'LOCAL_AIR_GAPPED');
  assert.strictEqual(capacity.allChecksPassed, true);
  assert.match(capacity.capacityHash, /^[0-9a-f]{64}$/);
});

check('capacidade: air-gap obrigaorio e parametrizacao invalida rejeitadas (fail-closed)', () => {
  assert.throws(
    () => planSapiensCapacity({ ...CAPACITY_INPUT, airGapped: false }),
    (err: unknown) => err instanceof CapacityPlanningError && err.code === 'AIR_GAP_REQUIRED',
  );
  assert.throws(
    () => planSapiensCapacity({ ...CAPACITY_INPUT, replicationFactor: 2 }),
    (err: unknown) => err instanceof CapacityPlanningError || (err as Error).message.includes('PARAM_INVALID'),
  );
});

console.log('== failover multi-site (RPO 0) ==');

const HEALTH_OK: SiteHealth = {
  siteId: 'DC-AGU-SECUNDARIO-01',
  replicationLagSeconds: 0,
  quorumNodesOnline: 5,
  quorumRequired: 5,
  witnessOnline: true,
};

check('failover: maquina de estados completa ate STEADY_PRIMARY com eventos hash-encadeados', () => {
  const controller = new FailoverController(
    { primarySiteId: 'DC-AGU-BRASILIA-01', secondarySiteId: 'DC-AGU-SECUNDARIO-01', maxRpoSeconds: 0, rtoTargetMinutes: 15 },
    clock,
  );
  assert.throws(() => controller.triggerFailover('sem sinal de saude'), FailoverGuardError);
  controller.reportHealth(HEALTH_OK);
  const ev1 = controller.triggerFailover('pane no site principal');
  assert.strictEqual(ev1.to, 'FAILOVER_IN_PROGRESS');
  const ev2 = controller.promoteSecondary();
  assert.strictEqual(controller.currentState, 'SECONDARY_ACTIVE');
  assert.strictEqual(controller.activeSite, 'DC-AGU-SECUNDARIO-01');
  controller.reportHealth({
    siteId: 'DC-AGU-BRASILIA-01',
    replicationLagSeconds: 0,
    quorumNodesOnline: 5,
    quorumRequired: 5,
    witnessOnline: true,
  });
  controller.failback('primario restabelecido');
  controller.completeFailback();
  assert.strictEqual(controller.currentState, 'STEADY_PRIMARY');
  for (const ev of controller.snapshot().events) {
    assert.match(ev.eventHash, /^[0-9a-f]{64}$/);
  }
  assert.strictEqual(ev2.sequence > ev1.sequence, true);
});

check('failover: RPO 0 violado (lag > 0) bloqueia promocao - sem perda de dados', () => {
  const controller = new FailoverController(
    { primarySiteId: 'DC-AGU-BRASILIA-01', secondarySiteId: 'DC-AGU-SECUNDARIO-01', maxRpoSeconds: 0, rtoTargetMinutes: 15 },
    clock,
  );
  controller.reportHealth({ ...HEALTH_OK, replicationLagSeconds: 7 });
  assert.throws(
    () => controller.triggerFailover('lag assincrono'),
    (err: unknown) => (err as FailoverGuardError).code === 'RPO_BREACH',
  );
  const witnessDown = new FailoverController(
    { primarySiteId: 'DC-AGU-BRASILIA-01', secondarySiteId: 'DC-AGU-SECUNDARIO-01', maxRpoSeconds: 0, rtoTargetMinutes: 15 },
    clock,
  );
  witnessDown.reportHealth({ ...HEALTH_OK, witnessOnline: false });
  assert.throws(
    () => witnessDown.triggerFailover('sem witness'),
    (err: unknown) => (err as FailoverGuardError).code === 'WITNESS_OFFLINE',
  );
});

console.log('== motorizacao de controle (plano de controle soberano) ==');

let control: AguControlPlane;
check('control plane: boot com baseline soberano e pools provisionados do manifesto', () => {
  control = AguControlPlane.fromRepoDefault(clock);
  assert.strictEqual(control.manifest.organization.tenantId, 'GOV-BR-AGU-01');
  assert.strictEqual(control.manifest.pools.length, 3);
  assert.deepStrictEqual([...control.pools.listPools()].sort(), [
    'POOL-AGU-AMORT-LFT',
    'POOL-AGU-INFRA-AUDIT',
    'POOL-AGU-RESERVA-B2G',
  ]);
  assert.match(control.configHash, /^[0-9a-f]{64}$/);
});

check('control plane: despacho do cruzamento com auditoria append-only', () => {
  const result = control.dispatch(
    { tenantSlug: 'agu-dr-stn', role: 'PROCURADOR_FEDERAL' as AguRole, subjectId: 'proc-001' },
    { action: 'cross.simulate', input: CROSS_INPUT },
  );
  assert.strictEqual(result.ok, true);
  assert.strictEqual(result.data.kind, 'CROSS_RESULT');
  if (result.data.kind === 'CROSS_RESULT') {
    assert.strictEqual(result.data.result.totals.conservationExact, true);
  }
  assert.match(result.audit.recordHash, /^[0-9a-f]{64}$/);
  assert.strictEqual(result.audit.sequence, 1);
});

check('control plane: RBAC bloqueia papel sem permissao (fail-closed, sem auditoria de execução)', () => {
  assert.throws(
    () =>
      control.dispatch(
        { tenantSlug: 'agu-dr-stn', role: 'CONSULTOR_READONLY' as AguRole, subjectId: 'read-001' },
        { action: 'cross.simulate', input: CROSS_INPUT },
      ),
    RbacDeniedError,
  );
  assert.throws(
    () =>
      control.dispatch(
        { tenantSlug: 'agu-dados-sigilosos', role: 'PROCURADOR_FEDERAL' as AguRole, subjectId: 'proc-002' },
        { action: 'cross.simulate', input: { ...CROSS_INPUT, tenantSlug: 'agu-dados-sigilosos' } },
      ),
    (err: unknown) => err instanceof SovereigntyViolationError,
  );
});

check('control plane: escrow + pool operados pelo despacho com conservacao global', () => {
  const routed = control.dispatch(
    { tenantSlug: 'agu-dr-stn', role: 'ANALISTA_DADOS_SOBERANOS' as AguRole, subjectId: 'analista-001' },
    { action: 'escrow.route', tenantSlug: 'agu-dr-stn', projection: cross.perYear[0] },
  );
  assert.strictEqual(routed.data.kind, 'ESCROW_ROUTED');
  if (routed.data.kind === 'ESCROW_ROUTED') {
    assert.strictEqual(routed.data.routed.length, 4);
  }
  const escrowAccount = escrowAccountOf('agu-dr-stn', 'DEBT_AMORTIZATION_ESCROW');
  const funded = control.dispatch(
    { tenantSlug: 'agu-dr-stn', role: 'ANALISTA_DADOS_SOBERANOS' as AguRole, subjectId: 'analista-001' },
    { action: 'pool.fund', tenantSlug: 'agu-dr-stn', escrowAccount, poolId: 'POOL-AGU-AMORT-LFT', cents: '5000000000', memo: 'consolidacao anual' },
  );
  assert.strictEqual(funded.data.kind, 'POOL_FUNDED');
  const settled = control.dispatch(
    { tenantSlug: 'agu-dr-stn', role: 'ANALISTA_DADOS_SOBERANOS' as AguRole, subjectId: 'analista-001' },
    { action: 'pool.settle', tenantSlug: 'agu-dr-stn', poolId: 'POOL-AGU-AMORT-LFT', dayIndex: 0 },
  );
  assert.strictEqual(settled.data.kind, 'POOL_SETTLED');
  if (settled.data.kind === 'POOL_SETTLED') {
    assert.match(settled.data.settlement.settlementHash, /^[0-9a-f]{64}$/);
  }
  const amortized = control.dispatch(
    { tenantSlug: 'agu-dr-stn', role: 'ANALISTA_DADOS_SOBERANOS' as AguRole, subjectId: 'analista-001' },
    { action: 'pool.amortize', tenantSlug: 'agu-dr-stn', poolId: 'POOL-AGU-AMORT-LFT', cents: '2000000000', memo: 'baixa D-0 LFT' },
  );
  assert.strictEqual(amortized.data.kind, 'POOL_AMORTIZED');
  const integrity = control.verifyEscrowAndPools();
  assert.strictEqual(integrity.escrow.valid, true);
  assert.strictEqual(integrity.escrow.conservationExact, true);
  assert.strictEqual(integrity.pools.valid, true);
});

check('control plane: failover TRIGGER + PROMOTE deixa o secundario ativo', () => {
  const health: SiteHealth = {
    siteId: 'DC-AGU-SECUNDARIO-01',
    replicationLagSeconds: 0,
    quorumNodesOnline: 5,
    quorumRequired: 5,
    witnessOnline: true,
  };
  const trigger = control.dispatch(
    { tenantSlug: 'agu-sapiens', role: 'OPERADOR_TI_SOVERAO' as AguRole, subjectId: 'sre-001' },
    { action: 'site.failover', step: 'TRIGGER', reason: 'pane principal', health },
  );
  assert.strictEqual(trigger.data.kind, 'FAILOVER');
  if (trigger.data.kind === 'FAILOVER') {
    assert.strictEqual(trigger.data.state, 'FAILOVER_IN_PROGRESS');
  }
  const promote = control.dispatch(
    { tenantSlug: 'agu-sapiens', role: 'OPERADOR_TI_SOVERAO' as AguRole, subjectId: 'sre-001' },
    { action: 'site.failover', step: 'PROMOTE', reason: 'promocao', health },
  );
  if (promote.data.kind === 'FAILOVER') {
    assert.strictEqual(promote.data.state, 'SECONDARY_ACTIVE');
    assert.strictEqual(promote.data.activeSite, 'DC-AGU-SECUNDARIO-01');
  }
});

check('control plane: policy.verify conforme e cadeia de auditoria integra', () => {
  const policy = control.dispatch(
    { tenantSlug: 'agu-sapiens', role: 'AUDITOR_SOBERANIA' as AguRole, subjectId: 'auditor-001' },
    { action: 'policy.verify' },
  );
  assert.strictEqual(policy.data.kind, 'POLICY_VERIFY');
  if (policy.data.kind === 'POLICY_VERIFY') {
    assert.strictEqual(policy.data.compliant, true);
  }
  const audit = control.dispatch(
    { tenantSlug: 'agu-sapiens', role: 'AUDITOR_SOBERANIA' as AguRole, subjectId: 'auditor-001' },
    { action: 'audit.verify' },
  );
  if (audit.data.kind === 'AUDIT_VERIFY') {
    assert.strictEqual(audit.data.valid, true);
  }
  const chains = control.verifyAuditChains();
  for (const chain of chains) {
    assert.strictEqual(chain.valid, true, 'cadeia ' + chain.tenantSlug + ' integra');
  }
  const capacityDispatch = control.dispatch(
    { tenantSlug: 'agu-sapiens', role: 'OPERADOR_TI_SOVERAO' as AguRole, subjectId: 'sre-002' },
    { action: 'capacity.plan', input: CAPACITY_INPUT },
  );
  assert.strictEqual(capacityDispatch.data.kind, 'CAPACITY_PLAN');
});

console.log('');
console.log('VALIDACAO AGU: ' + passed + '/' + (passed + failed) + ' validacoes OK');
if (failed > 0) {
  console.error('FALHAS: ' + failed);
  process.exit(1);
}

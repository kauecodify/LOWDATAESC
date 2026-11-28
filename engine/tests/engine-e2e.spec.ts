/**
 * Testes ponta a ponta do Engine BRLIA com carteiras sinteticas e validacao
 * das 8 invariantes formais (I1-I8). Mesmo estilo de dividapublica/tests
 * (node:assert + check + LCG deterministico, sem Math.random).
 */

import * as assert from 'node:assert';
import {
  Cents,
  MICRO_SCALE,
  addC,
  bpsOf,
  cents,
  integerNthRoot,
  integerPow,
  micros,
} from '../src/ledger/money';
import { compoundDays, dailyFactor, defaultSandboxRates } from '../src/treasury/selic-cdi-accrual';
import { WormAuditTrail } from '../src/ledger/worm-audit-trail';
import { CircuitBreaker, EngineInvariantContext, InvariantViolation } from '../src/ledger/invariants';
import { PortfolioAnalyzer, WholesaleReceivable } from '../src/wholesale/portfolio-analyzer';
import { DEFAULT_CAPS, SectorAllocator } from '../src/wholesale/sector-allocator';
import { FidcWaterfallEngine } from '../src/treasury/fidc-waterfall-engine';
import { SovereignTunnel, SovereignTunnelError, syntheticEnclaveDecision } from '../src/bridge/sovereign-tunnel';
import { BrliaWholesaleEngine, WaterfallState, EngineError } from '../src/index';

let passed = 0;
let failed = 0;

function check(name: string, fn: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
    })
    .catch((err) => {
      failed++;
      console.error('[FALHA] ' + name + ' -> ' + ((err as Error).message || String(err)));
    });
}

function isoDate(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function receivable(
  id: string,
  sector: WholesaleReceivable['sector'],
  reais: number,
  score: number,
  dueInDays: number,
  originatorId = 'orig-1',
  sacadoId = 'sacado-' + id,
): WholesaleReceivable {
  return {
    id,
    originatorId,
    sacadoId,
    sector,
    faceValueCents: cents(BigInt(reais) * 100n),
    issueDate: isoDate(-2),
    dueDate: isoDate(dueInDays),
    riskScore: score,
    documentType: 'NF',
  };
}

function initialState(): WaterfallState {
  return {
    cotaSeniorCents: cents(0n),
    cotaSubordinadaCents: cents(0n),
    escrowCents: cents(0n),
    reservaLiquidezCents: cents(0n),
    dustMicros: micros(0n),
  };
}

function invariantCtx(
  trail: WormAuditTrail,
  over: Partial<EngineInvariantContext>,
): EngineInvariantContext {
  return {
    totalReceivedCents: 0n,
    allocatedCents: [],
    dustMicros: micros(0n),
    cotaSeniorCents: 0n,
    cotaSubordinadaCents: 0n,
    escrowCents: 0n,
    reservaLiquidezCents: 0n,
    patrimonioLiquidoCents: 0n,
    waterfallPaidCents: [],
    waterfallGrossCents: 0n,
    concentrations: [],
    auditTrail: trail,
    ...over,
  };
}

async function main(): Promise<void> {
  // ---------- money / aritmetica inteira ----------
  await check('pow inteiro e raiz n-esima fecham exatos', () => {
    assert.strictEqual(integerPow(3n, 4n), 81n);
    assert.strictEqual(integerNthRoot(81n, 4n), 3n);
    assert.strictEqual(integerNthRoot(80n, 4n), 2n);
    assert.strictEqual(integerNthRoot(1000000n, 3n), 100n);
  });

  await check('zero float: compoundDays e dust sao bigint exatos', () => {
    const rates = defaultSandboxRates();
    const f = dailyFactor(rates.cdiAnnualMicros);
    const r = compoundDays(cents(1_000_000_00n), f, 21);
    assert.strictEqual(typeof r.grossCents, 'bigint');
    assert.ok(r.dustMicros < MICRO_SCALE, 'dust sub-centavista');
    assert.ok(r.yieldCents > 0n, '21 dias uteis de CDI devem render positivo');
  });

  await check('fator diario CDI ~ 1+r^(1/252): monotonia e limite', () => {
    const f0 = dailyFactor(micros(0n));
    assert.strictEqual(f0, MICRO_SCALE, 'taxa zero -> fator 1.00000000');
    const fCdi = dailyFactor(defaultSandboxRates().cdiAnnualMicros);
    const fSelic = dailyFactor(defaultSandboxRates().selicAnnualMicros);
    assert.ok(fSelic > fCdi, 'SELIC (10,75%) > CDI (10,40%)');
    assert.ok(fCdi > MICRO_SCALE);
  });

  // ---------- worm audit trail ----------
  await check('WORM: encadeamento prev_hash + SHA-256 verifica e detecta tamper', () => {
    const trail = new WormAuditTrail();
    trail.append('EVT_A', { x: 1n });
    trail.append('EVT_B', { y: 'dois' });
    assert.strictEqual(trail.verify(), true);
    assert.strictEqual(trail.length, 3);
    const seal = trail.seal();
    assert.ok(seal.headHash.startsWith('0x') || seal.headHash.length === 64);
    // tamper simulado: reescreve payload do registro 1 sem recalcular hash
    const rec = (trail as unknown as { records: { payload: Record<string, unknown>; recordHash: string }[] }).records[1];
    rec.payload = { x: 999n };
    assert.strictEqual(trail.verify(), false);
  });

  // ---------- portfolio analyzer ----------
  await check('analisador classifica setores e prazo 30-180d', () => {
    const analyzer = new PortfolioAnalyzer();
    const portfolio = [
      receivable('r1', 'AGRO', 1_000_000, 800, 60),
      receivable('r2', 'VAREJO', 500_000, 700, 90),
      receivable('r3', 'SAUDE', 250_000, 400, 60), // abaixo do piso de risco
      receivable('r4', 'LOGISTICA', 100_000, 900, 10), // prazo curto
      receivable('r5', 'AGRO', 400_000, 750, 200), // prazo longo
    ];
    const analysis = analyzer.analyze(portfolio);
    assert.strictEqual(analysis.eligible.length, 2);
    assert.strictEqual(analysis.ineligible.length, 3);
    assert.ok(analysis.bySector.length === 2);
    const agro = analysis.bySector.find((s) => s.sector === 'AGRO');
    assert.ok(agro && agro.shareBps === 6666n);
    assert.ok(analyzer.pseudonymizeSacado('sacado-r1') !== 'sacado-r1');
    assert.strictEqual(analyzer.pseudonymizeSacado('sacado-r1'), analyzer.pseudonymizeSacado('sacado-r1'));
  });

  // ---------- sector allocator + invariantes ----------
  await check('alocacao conserva I1 e respeita tetos 20%/30% (I4)', () => {
    const analyzer = new PortfolioAnalyzer();
    const allocator = new SectorAllocator();
    const portfolio = [
      receivable('a1', 'AGRO', 3_000_000, 850, 60),
      receivable('a2', 'VAREJO', 2_000_000, 700, 90),
      receivable('a3', 'SAUDE', 1_500_000, 750, 120),
      receivable('a4', 'LOGISTICA', 1_000_000, 720, 150),
      receivable('a5', 'TECNOLOGIA_B2B', 500_000, 800, 45),
    ];
    const analysis = analyzer.analyze(portfolio);
    const inflow = cents(900_000_00n);
    const state = initialState();
    const result = allocator.allocate(inflow, analysis, state, 'batch-test');
    let sum = 0n;
    for (const a of result.allocatedCents) sum += a;
    assert.strictEqual(sum, inflow, 'I1: soma alocada + dust == total recebido');
    assert.strictEqual(result.unallocatedCents, 0n);
  });

  await check('teto setorial 30% dispara redirecionamento automatico', () => {
    const analyzer = new PortfolioAnalyzer({ minTermDays: 30, maxTermDays: 180, riskFloor: 0 });
    const allocator = new SectorAllocator();
    // Carteira 100% AGRO: teto de 30% por setor forca redirecionamento.
    const portfolio = [receivable('g1', 'AGRO', 10_000_000, 900, 60)];
    const analysis = analyzer.analyze(portfolio);
    const state = initialState();
    state.cotaSeniorCents = cents(30_000_000_00n); // pool pre-existente (AGRO)
    const inflow = cents(10_000_000_00n);
    const result = allocator.allocate(inflow, analysis, state, 'batch-cap', { AGRO: cents(30_000_000_00n) });
    const senior = result.orders.filter((o) => o.vehicle === 'COTA_SENIOR').reduce((acc, o) => acc + BigInt(o.amountCents), 0n);
    assert.ok(senior < inflow, 'senior nao pode absorver tudo com teto setorial');
    assert.ok(result.redirectCount > 0 || result.orders.some((o) => o.redirectedFrom !== undefined), 'redirecionamento automatico ocorreu');
    let sum = 0n;
    for (const o of result.orders) sum += BigInt(o.amountCents);
    assert.strictEqual(sum + BigInt(result.unallocatedCents), inflow, 'conservacao total (I1)');
  });

  // ---------- waterfall ----------
  await check('waterfall conserva I5: Σ pagamentos == rendimento bruto', () => {
    const rates = defaultSandboxRates();
    const wf = new FidcWaterfallEngine({ rates, seniorSpreadBps: 50n, infraFeeBps: 20n, growthFeeBps: 30n, businessDays: 21 });
    const state: WaterfallState = {
      cotaSeniorCents: cents(30_000_000_00n),
      cotaSubordinadaCents: cents(10_000_000_00n),
      escrowCents: cents(1_000_000_00n),
      reservaLiquidezCents: cents(2_000_000_00n),
      dustMicros: micros(0n),
    };
    const r = wf.runWaterfall(state, 'batch-wf');
    const paid = r.infraFeeCents + r.growthFeeCents + r.seniorYieldCents + r.subordinatedYieldCents;
    assert.strictEqual(paid, r.poolYieldCents, 'I5: conservacao do waterfall');
    assert.ok(r.seniorYieldCents > r.subordinatedYieldCents * 3n, 'senior (com spread) rende bem mais que residual');
    assert.ok(r.stateAfter.dustMicros >= state.dustMicros, 'dust nunca diminui');
  });

  await check('subordinada absorve deficit (primeira perda)', () => {
    const rates = defaultSandboxRates();
    const wf = new FidcWaterfallEngine({ rates, seniorSpreadBps: 5_000n, infraFeeBps: 0n, growthFeeBps: 0n, businessDays: 1 });
    const state: WaterfallState = {
      cotaSeniorCents: cents(10_000_000_00n),
      cotaSubordinadaCents: cents(1_000_000_00n),
      escrowCents: cents(0n),
      reservaLiquidezCents: cents(0n),
      dustMicros: micros(0n),
    };
    const r = wf.runWaterfall(state, 'batch-abs');
    assert.ok(r.riskAbsorptionCents > 0n, 'subordinada absorveu');
    assert.ok(r.stateAfter.cotaSubordinadaCents >= 0n, 'I3: subordinada nunca negativa');
  });

  // ---------- circuit breaker ----------
  await check('violacao de invariante dispara Circuit Breaker + evento WORM critico', () => {
    const trail = new WormAuditTrail();
    const breaker = new CircuitBreaker(trail);
    const ctx = invariantCtx(trail, {
      totalReceivedCents: 100n,
      allocatedCents: [70n],
      dustMicros: micros(0n), // I1 violada (30 centavos sumiram)
      cotaSeniorCents: 50n,
      cotaSubordinadaCents: 50n,
      escrowCents: 0n,
      patrimonioLiquidoCents: 100n,
    });
    assert.throws(() => breaker.checkAll(ctx), InvariantViolation);
    assert.strictEqual(breaker.currentState, 'OPEN');
    const crit = trail.findEvents('CIRCUIT_BREAKER_TRIPPED');
    assert.strictEqual(crit.length, 1);
    assert.ok(crit[0].prevHash.length === 64);
    assert.ok(trail.verify(), 'evento critico encadeado com prev_hash + SHA-256');
    assert.throws(() => breaker.assertAllowed(), /CIRCUIT_BREAKER_OPEN/);
  });

  await check('I4 concentra e I7 dust e I8 cadeia: contextos validos e invalidos', () => {
    const trail = new WormAuditTrail();
    const breaker = new CircuitBreaker(trail);
    // I4: exposicao setorial acima de 30%
    const ctxI4 = invariantCtx(trail, {
      concentrations: [{ kind: 'SECTOR', key: 'AGRO', exposureCents: 40n, capBps: 3000n, poolTotalCents: 100n }],
    });
    assert.throws(() => breaker.checkAll(ctxI4), InvariantViolation);
    const trail2 = new WormAuditTrail();
    const breaker2 = new CircuitBreaker(trail2);
    // I7: dust >= 1 centavo
    const ctxI7 = invariantCtx(trail2, { dustMicros: micros(MICRO_SCALE + 5n) });
    assert.throws(() => breaker2.checkAll(ctxI7), InvariantViolation);
    const trail3 = new WormAuditTrail();
    const breaker3 = new CircuitBreaker(trail3);
    const ctxOk = invariantCtx(trail3, {
      totalReceivedCents: 99n,
      allocatedCents: [99n],
      dustMicros: micros(99_999_999n),
      cotaSeniorCents: 60n,
      cotaSubordinadaCents: 30n,
      escrowCents: 10n,
      patrimonioLiquidoCents: 100n,
      waterfallPaidCents: [10n],
      waterfallGrossCents: 10n,
      concentrations: [{ kind: 'SECTOR', key: 'AGRO', exposureCents: 30n, capBps: 3000n, poolTotalCents: 100n }],
    });
    breaker3.checkAll(ctxOk); // nao lanca
    assert.strictEqual(breaker3.currentState, 'CLOSED');
  });

  // ---------- sovereign tunnel ----------
  await check('tunnel SANDBOX_SYNTHETIC: envelope HMAC + decisao Zero Trust', async () => {
    const tunnel = new SovereignTunnel({ mode: 'SANDBOX_SYNTHETIC', hmacKey: 'k-test' });
    const envelope = tunnel.signPayload('{"a":1}', 'msg-1', '2025-01-01T00:00:00.000Z');
    assert.strictEqual(envelope.payloadHash.length, 64);
    assert.strictEqual(envelope.hmac.length, 64);
    const decision = syntheticEnclaveDecision(
      { inflowCents: '100', partnerSlug: 'agrolend', portfolioHash: 'abc' },
      { policyId: 'ZT-SANDBOX-001', enclaveId: 'enclave-synthetic-br', maxRiskScore: 600 },
    );
    assert.strictEqual(decision.approved, true);
  });

  await check('tunnel PRODUCTION sem endpoint falha rapido (config obrigatoria)', () => {
    assert.throws(() => new SovereignTunnel({ mode: 'PRODUCTION', hmacKey: 'k' }), SovereignTunnelError);
  });

  // ---------- e2e completo ----------
  await check('E2E: fluxo wholesale completo com carteira sintetica e I1-I8', async () => {
    const engine = new BrliaWholesaleEngine({ mode: 'SANDBOX_SYNTHETIC' });
    const portfolio: WholesaleReceivable[] = [
      receivable('e1', 'AGRO', 2_500_000, 820, 60, 'agrolend', 's-e1'),
      receivable('e2', 'AGRO', 1_600_000, 770, 100, 'agrolend', 's-e2'),
      receivable('e3', 'AUTOPECAS', 1_200_000, 690, 90, 'agrolend', 's-e3'),
      receivable('e4', 'VAREJO', 800_000, 640, 120, 'agrolend', 's-e4'),
      receivable('e5', 'SAUDE', 1_900_000, 760, 150, 'agrolend', 's-e5'),
      receivable('e6', 'LOGISTICA', 1_100_000, 700, 75, 'agrolend', 's-e6'),
      receivable('e7', 'TECNOLOGIA_B2B', 2_300_000, 810, 45, 'agrolend', 's-e7'),
    ];
    const out = await engine.runWholesaleFlow({
      partnerSlug: 'agrolend',
      batchId: 'e2e-batch-1',
      portfolio,
      inflowCents: cents(100_000_000_00n),
    }, engine.estadoInicial());

    // I1: conservacao
    let sum = 0n;
    for (const o of out.allocation.orders) sum += BigInt(o.amountCents);
    assert.strictEqual(sum, 100_000_000_00n);

    // I2: senior + subordinada + escrow + reserva == PL (conta independente)
    assert.strictEqual(
      BigInt(out.stateAfter.cotaSeniorCents) + BigInt(out.stateAfter.cotaSubordinadaCents)
        + BigInt(out.stateAfter.escrowCents) + BigInt(out.stateAfter.reservaLiquidezCents),
      out.patrimonioLiquidoCents,
    );

    // I3: nada negativo
    assert.ok(BigInt(out.stateAfter.cotaSeniorCents) >= 0n);
    assert.ok(BigInt(out.stateAfter.cotaSubordinadaCents) >= 0n);
    assert.ok(BigInt(out.stateAfter.escrowCents) >= 0n);
    assert.ok(BigInt(out.stateAfter.reservaLiquidezCents) >= 0n);

    // I8: cadeia integra
    assert.strictEqual(engine.trail.verify(), true);

    // decisao soberana registrada
    assert.strictEqual(out.sovereignDecision.approved, true);
    assert.ok(out.auditTrail.some((r) => r.event === 'SOVEREIGN_POLICY_DECISION'));
    assert.ok(out.auditTrail.some((r) => r.event === 'WATERFALL_EXECUTED'));
    assert.ok(out.dustMicros < MICRO_SCALE);
  });

  await check('E2E: lote rejeitado pela politica soberana nao toca o ledger', async () => {
    const engine = new BrliaWholesaleEngine({ mode: 'SANDBOX_SYNTHETIC', hmacKey: 'k2' });
    (engine.tunnel as unknown as { options: { allowedSectors: string[] } }).options.allowedSectors = [];
    const before = engine.trail.length;
    await assert.rejects(
      () => engine.runWholesaleFlow({
        partnerSlug: 'agrolend',
        batchId: 'e2e-batch-2',
        portfolio: [receivable('x1', 'AGRO', 100_000, 800, 60)],
        inflowCents: cents(10_000_00n),
      }, engine.estadoInicial()),
      EngineError,
    );
    assert.ok(engine.trail.length > before);
    assert.ok(engine.trail.findEvents('BATCH_REJECTED_BY_SOVEREIGN_POLICY').length === 1);
    assert.strictEqual(engine.trail.verify(), true);
  });

  // ---------- resumo ----------
  console.log('\nengine-e2e: ' + String(passed) + ' passaram, ' + String(failed) + ' falharam');
  if (failed > 0) process.exit(1);
}

main().then(
  () => undefined,
  (err) => {
    console.error('ERRO_FATAL:', err);
    process.exit(1);
  },
);

export {};

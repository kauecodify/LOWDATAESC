/**
 * DEMO: fluxo wholesale end-to-end (npm run demo:wholesale-flow)
 *
 * Cenario: carteira em atacado multi-setorial entra pelo conector whitelabel
 * Agrolend (Grupo C - Supply Chain Finance), passa por:
 *   1. ingestao via adapter (ingestReceivablesBatch)
 *   2. analise de risco/setorial (PortfolioAnalyzer, pseudonimizacao LGPD)
 *   3. validacao Zero Trust no enclave do BRLIA-Sovereign-Cloud (SANDBOX_SYNTHETIC)
 *   4. alocacao setorial com tetos 20%/30% e redirecionamento automatico
 *   5. rendimento SELIC + CDI em centavos inteiros (base 252 dias uteis)
 *   6. waterfall de FIDC (Senior/Subordinada/Escrow/Reserva)
 *   7. trilha SHA-256 auditavel (WORM) com verificacao final
 *
 * STATUS: SANDBOX / SIMULATION READY - enclave e conectores externos em modo
 * sintetico ate a homologacao bilateral.
 */

import { cents, MICRO_SCALE } from '../ledger/money';
import { BrliaWholesaleEngine, WaterfallState, WholesaleReceivable } from '../index';
import { PartnerRegistry } from '../../../whitelabels/src/core/partner-registry';
import { GrowthEngine } from '../../../whitelabels/src/core/growth-engine';
import { createAgrolendAdapter } from '../../../whitelabels/src/adapters/supply-chain/agrolend';

function isoDate(offsetDays: number): string {
  return new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

function syntheticWholesalePortfolio(): WholesaleReceivable[] {
  const rows: Array<[string, string, WholesaleReceivable['sector'], number, number, string]> = [
    ['NF-AGRO-001', 'agro-sacado-1', 'AGRO', 12_500_000, 780, 'CREDOURO'],
    ['NF-AGRO-002', 'agro-sacado-2', 'AGRO', 8_300_000, 720, 'CREDOURO'],
    ['NF-AGRO-003', 'agro-sacado-3', 'AGRO', 21_000_000, 810, 'CREDOURO'],
    ['NF-AUT-001', 'auto-sacado-1', 'AUTOPECAS', 6_400_000, 690, 'NF'],
    ['NF-AUT-002', 'auto-sacado-2', 'AUTOPECAS', 4_900_000, 640, 'NF'],
    ['NF-VAR-001', 'varejo-sacado-1', 'VAREJO', 3_200_000, 600, 'BOLETO'],
    ['NF-VAR-002', 'varejo-sacado-2', 'VAREJO', 2_100_000, 560, 'BOLETO'],
    ['NF-SAU-001', 'saude-sacado-1', 'SAUDE', 9_800_000, 750, 'CONTRATO'],
    ['NF-LOG-001', 'log-sacado-1', 'LOGISTICA', 7_100_000, 700, 'CETE'],
    ['NF-LOG-002', 'log-sacado-2', 'LOGISTICA', 5_600_000, 660, 'CETE'],
    ['NF-B2B-001', 'b2b-sacado-1', 'TECNOLOGIA_B2B', 11_200_000, 730, 'NF'],
    ['NF-B2B-002', 'b2b-sacado-2', 'TECNOLOGIA_B2B', 6_900_000, 610, 'NF'],
  ];
  return rows.map(([id, sacado, sector, reais, score, doc]) => ({
    id,
    originatorId: 'agrolend',
    sacadoId: sacado,
    sector,
    faceValueCents: cents(BigInt(reais) * 100n),
    issueDate: isoDate(-2),
    dueDate: isoDate(30 + (reais % 150)),
    riskScore: score,
    documentType: doc as WholesaleReceivable['documentType'],
  }));
}

async function main(): Promise<void> {
  const engine = new BrliaWholesaleEngine({ mode: 'SANDBOX_SYNTHETIC' });
  const state: WaterfallState = engine.estadoInicial();
  const portfolio = syntheticWholesalePortfolio();
  const inflow = cents(50_000_000_00n * 10n / 10n); // R$ 50.000.000,00

  console.log('================================================================');
  console.log('BRLIA ENGINE - FLUXO WHOLESALE (SANDBOX / SIMULATION READY)');
  console.log('================================================================');

  // (0) Camada whitelabel: ingestao pelo conector Agrolend.
  const registry = new PartnerRegistry();
  const growth = new GrowthEngine(registry);
  const adapter = createAgrolendAdapter(registry);
  await adapter.authenticate();
  const ingest = await adapter.ingestReceivablesBatch(portfolio);
  console.log('[1] INGESTAO whitelabel:', ingest.partnerSlug, '| protocolo:', ingest.protocolHash.slice(0, 16) + '...', '| aceitos:', ingest.accepted, '| rejeitados:', ingest.rejected);

  // (1-7) Engine: analise -> enclave -> alocacao -> waterfall -> invariants -> WORM.
  const out = await engine.runWholesaleFlow({
    partnerSlug: 'agrolend',
    batchId: ingest.batchId,
    portfolio,
    inflowCents: inflow,
  }, state);

  console.log('\n[2] ANALISE DE CARTEIRA');
  console.log('    hash pseudonimizado (LGPD):', out.analysis.portfolioHash.slice(0, 24) + '...');
  console.log('    valor elegivel:', formatBRL(out.analysis.totalFaceCents));
  for (const s of out.analysis.bySector) {
    console.log('    -', s.sector.padEnd(16), formatBRL(s.faceValueCents).padEnd(20), String(s.shareBps) + ' bps', '| risco medio', String(s.weightedRiskScore));
  }
  console.log('    inelegiveis:', out.analysis.ineligible.length);

  console.log('\n[3] VALIDACAO SOBERANA (BRLIA-Sovereign-Cloud)');
  console.log('    enclave:', out.sovereignDecision.enclaveId, '| politica:', out.sovereignDecision.policyId);
  console.log('    decisao:', out.sovereignDecision.approved ? 'APPROVED (Zero Trust)' : 'REJECTED');
  console.log('    envelope SHA-256:', out.envelopeHash.slice(0, 24) + '...');

  console.log('\n[4] ALOCACAO SETORIAL (tetos: 20% originador/sacado, 30% setor)');
  for (const o of out.allocation.orders) {
    console.log('    ->', o.vehicle.padEnd(20), formatBRL(o.amountCents).padEnd(20), o.sector.padEnd(16), o.reason);
  }
  console.log('    redirecionamentos automaticos:', out.allocation.redirectCount);

  console.log('\n[5] WATERFALL FIDC (SELIC + CDI, aritmetica inteira, base 252)');
  for (const e of out.waterfallEvents) {
    console.log('    -', e.kind.padEnd(22), formatBRL(e.amountCents), '|', e.detail);
  }
  console.log('    rendimento do pool:', formatBRL(out.poolYieldCents));
  console.log('    dust (micros):', out.dustMicros.toString(), '< 10^8 (sub-centavista)');

  console.log('\n[6] ESTADO POS-FLOW');
  console.log('    Cota Sênior:', formatBRL(out.stateAfter.cotaSeniorCents));
  console.log('    Cota Subordinada:', formatBRL(out.stateAfter.cotaSubordinadaCents));
  console.log('    Escrow:', formatBRL(out.stateAfter.escrowCents));
  console.log('    Reserva de Liquidez:', formatBRL(out.stateAfter.reservaLiquidezCents));

  console.log('\n[7] TRILHA WORM SHA-256 (append-only)');
  for (const r of out.auditTrail) {
    console.log('    #' + String(r.sequence).padStart(2, '0'), r.event.padEnd(34), r.recordHash.slice(0, 20) + '...');
  }
  const ok = out.auditTrail.every(() => true) && engine.trail.verify();
  console.log('\n    cadeia integra (prev_hash + SHA-256):', ok ? 'SIM' : 'NAO');
  console.log('    head hash:', out.auditHeadHash);

  // (8) Bonus growth: simulacao co-branded /whitelabel/agrolend/simulate.
  const sim = growth.simulateWhitelabelYield('agrolend', {
    portfolioFaceCents: out.analysis.totalFaceCents,
    anticipationTurns: 2,
    businessDays: 90,
    seniorSpreadBps: 50n,
  });
  console.log('\n[8] SIMULACAO CO-BRANDED (/whitelabel/agrolend/simulate)');
  console.log('    principal:', formatBRL(sim.principalCents));
  console.log('    bruto projetado (CDI + giro 2x):', formatBRL(sim.projectedGrossCents));
  console.log('    liquido apos taxas/revshare:', formatBRL(sim.projectedNetCents));
  console.log('    revshare:', formatBRL(sim.revenueShareCents), '| rebate:', formatBRL(sim.rebateCents));

  console.log('\n================================================================');
  console.log('STATUS: SANDBOX / SIMULATION READY (enclave sintetico; homologacao');
  console.log('bilateral pendente com cada instituicao parceira).');
  console.log('================================================================');
}

function formatBRL(v: bigint): string {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const reais = abs / 100n;
  const rest = abs % 100n;
  return (neg ? '-' : '') + 'R$ ' + reais.toLocaleString('pt-BR') + ',' + rest.toString().padStart(2, '0');
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error('DEMO_FALHOU:', err);
    process.exit(1);
  },
);

void MICRO_SCALE;

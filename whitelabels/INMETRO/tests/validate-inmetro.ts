/**
 * Validacao ponta a ponta do plano de controle INMETRO (mesmo estilo de
 * engine/tests e dividapublica/tests: node:assert + check + determinismo
 * LCG, sem Math.random). Cobre os 6 modulos obrigatorios, RBAC, Low-Data
 * (nenhum vazamento de payload sensivel) e a cadeia de auditoria WORM.
 *
 * Execucao: npm run test:inmetro
 */

import * as assert from 'node:assert';
import { TenantRegistry } from '../registry/tenant-registry';
import { assertAllowed, isAllowed, RbacDeniedError, permissionsOf } from '../registry/rbac';
import { EquivalenceRegistry } from '../registry/equivalence-registry';
import { RegulatoryIngestConnector } from '../integrations/connectors';
import { EarlyWarningEngine, hsHeadingOf, NcmRegistration } from '../integrations/early-warning';
import { classifyMeasure, DossierGenerator, TbtMeasureInput } from '../engines/legal-triage';
import { DigitalProductPassport, DigitalProductPassportEngine, DppInput, DppVerificationError } from '../engines/dpp';
import {
  ratesForYear,
  simulateEc132Matrix,
  simulateTaxImpact,
  validateTaxEnvironmentalSeal,
  TaxSimulationInput,
} from '../engines/tax-impact';
import { GreenwashingScanner, GreenwashingClaim, CertificateRecord } from '../engines/greenwashing';
import { EsgDatasetBuilder } from '../engines/esg-api';
import { InmetroOrchestrator, OrchestratorModuleDisabledError } from '../runtime/orchestrator';
import { resolveTenantRequest, nextTenantMiddlewareResponse, TenantResolutionError } from '../runtime/tenant-middleware';
import { AUDIT_GENESIS_HASH } from '../runtime/audit-chain';

let passed = 0;
let failed = 0;

function check(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.error('[FALHA] ' + name + ' -> ' + ((err as Error).message || String(err)));
  }
}

const NOW = '2025-06-01T12:00:00.000Z';
const clock = () => NOW;
const SIGNING_KEY = (slug: string) => 'test-signing-key-' + slug;

check('registry: 4 tenants white-label carregados com hash de config', () => {
  const registry = new TenantRegistry();
  assert.strictEqual(registry.size, 4);
  assert.match(registry.configHash, /^[0-9a-f]{64}$/);
  assert.deepStrictEqual(
    registry.list().map((t) => t.slug).sort(),
    ['corporate-b3', 'fiesp-derex', 'inmetro-sgt3', 'ipem-sp-vigilancia'],
  );
});

check('registry: resolucao por dominio customizado e tema CSS variables', () => {
  const registry = new TenantRegistry();
  const viaCustom = registry.resolveByDomain('derex.com.br');
  assert.strictEqual(viaCustom.slug, 'fiesp-derex');
  const ctx = registry.resolveContext('ipem-sp-vigilancia', NOW);
  assert.strictEqual(ctx.themeCssVariables['--wl-primary'], '#7A0C2E');
  assert.strictEqual(ctx.isFeatureEnabled('VIGILANCIA_GREENWASHING'), true);
  assert.strictEqual(ctx.isFeatureEnabled('COMPLIANCE_TRIBUTARIO_EC132'), false);
});

check('middleware: resolucao por path e por host + 404 para host desconhecido', () => {
  const registry = new TenantRegistry();
  const byPath = resolveTenantRequest(registry, { host: 'unknown.io', pathTenantSlug: 'corporate-b3' }, NOW);
  assert.strictEqual(byPath.resolvedVia, 'PATH');
  const byHost = resolveTenantRequest(registry, { host: 'sgt3.inmetro.gov.br' }, NOW);
  assert.strictEqual(byHost.tenant.slug, 'inmetro-sgt3');
  assert.throws(() => resolveTenantRequest(registry, { host: 'desconhecido.com.br' }, NOW), TenantResolutionError);
  const response = nextTenantMiddlewareResponse(registry, { host: 'fiscalizacao.ipem.sp.gov.br' }, NOW);
  assert.strictEqual(response.status, 200);
  assert.strictEqual(response.headers['x-lowdataesc-tenant'], 'ipem-sp-vigilancia');
  assert.strictEqual(nextTenantMiddlewareResponse(registry, { host: 'nope.com.br' }, NOW).status, 404);
});

check('RBAC: matriz granular e negacao para INVESTIDOR_READONLY', () => {
  const registry = new TenantRegistry();
  const tenant = registry.get('inmetro-sgt3');
  assertAllowed(tenant, 'REGULADOR_INMETRO_IPEM', 'fiscalizacao:inspect');
  assertAllowed(tenant, 'EXPORTADOR_CORPORATIVO', 'dpp:issue');
  assert.strictEqual(isAllowed(tenant, 'INVESTIDOR_READONLY', 'dpp:issue'), false);
  assert.throws(() => assertAllowed(tenant, 'INVESTIDOR_READONLY', 'dpp:issue'), RbacDeniedError);
  assert.deepStrictEqual(permissionsOf('AUDITOR_OAC'), ['regulatory:read', 'dpp:verify', 'equivalence:assess', 'esg:read']);
  assert.throws(() => assertAllowed(registry.get('ipem-sp-vigilancia'), 'EXPORTADOR_CORPORATIVO', 'dpp:issue'), RbacDeniedError);
});

check('equivalencia: ABNT-14024 -> ISO-14024 EQUIVALENTE e -> EU-ECOLABEL PARCIAL', () => {
  const engine = new EquivalenceRegistry();
  const iso = engine.assess('ABNT-14024', 'ISO-14024');
  assert.strictEqual(iso.verdict, 'EQUIVALENTE');
  const ecolabel = engine.assess('ABNT-14024', 'EU-ECOLABEL');
  assert.strictEqual(ecolabel.verdict, 'PARCIAL');
  assert.ok(ecolabel.evidenceRequired.includes('RELATORIO_ACV_PEF'));
  const sgt3 = engine.assess('SGT3-RES-ROTULAGEM', 'ISO-14024');
  assert.strictEqual(sgt3.verdict, 'PARCIAL');
  assert.throws(() => engine.assess('NORMA-INEXISTENTE', 'ISO-14024'), /UNKNOWN_NORM/);
});

check('conector: ingestao deterministica (mesma seed, mesmo lote)', () => {
  const a = new RegulatoryIngestConnector(clock);
  const b = new RegulatoryIngestConnector(clock);
  const batchA = a.ingestBatch('OMC_TBT', 42, 5);
  const batchB = b.ingestBatch('OMC_TBT', 42, 5);
  assert.deepStrictEqual(batchA, batchB);
  assert.strictEqual(batchA.length, 5);
  assert.ok(batchA.every((n) => n.consultationDeadline > n.dateIssued));
  const espr = new RegulatoryIngestConnector(clock).ingestBatch('EU_ESPR', 7, 3);
  assert.ok(espr.every((n) => n.requirementTags.some((t) => ['DURABILIDADE', 'REPARABILIDADE', 'CONTEUDO_RECICLADO'].includes(t))));
});

check('early warning: alerta antes do fim da consulta publica (NCM x HS)', () => {
  const engine = new EarlyWarningEngine();
  const notifications = new RegulatoryIngestConnector(clock).ingestBatch('EU_ESPR', 11, 4);
  const target = notifications[0];
  const ncmCode = target.hsHeadings[0].replace('HS', '') + '10';
  const ncms: NcmRegistration[] = [
    {
      tenantSlug: 'fiesp-derex',
      ncmCode,
      hsHeading: hsHeadingOf(ncmCode),
      productDescription: 'Resinas de policloreto de vinila',
      supplyChain: 'PLASTICOS',
      exportVolumeBrlCentsPerYear: '500000000',
    },
  ];
  assert.strictEqual(hsHeadingOf(ncmCode), target.hsHeadings[0]);
  const alerts = engine.generateAlerts('fiesp-derex', ncms, notifications, NOW);
  assert.strictEqual(alerts.length, 1);
  assert.ok(['CRITICO', 'ALTO', 'MEDIO'].includes(alerts[0].severity));
  assert.strictEqual(alerts[0].notificationId, target.notificationId);
  const status = engine.supplyChainStatus(alerts, ncms);
  assert.strictEqual(status[0].supplyChain, 'PLASTICOS');
  assert.strictEqual(status[0].alertCount, 1);
});

function measure(overrides: Partial<TbtMeasureInput> = {}): TbtMeasureInput {
  return {
    measureId: 'MED-EU-2025-001',
    importingMember: 'Uniao Europeia',
    measureDescription: 'Requisito de rotulagem de pegada de carbono para siderurgia',
    ncmCodes: ['72061000'],
    hasInternationalStandard: true,
    internationalStandardRef: 'ISO 14067',
    scientificBasisPresent: true,
    objectiveJustified: true,
    proportionalToObjective: true,
    discriminatesAgainstImports: false,
    acceptanceOfForeignEquivalent: true,
    consultationDeadline: '2025-07-30',
    ...overrides,
  };
}

check('triagem juridica: 3 classes TBT e janela OMC de 60 dias', () => {
  const legitimo = classifyMeasure(measure(), NOW);
  assert.strictEqual(legitimo.classification, 'REQUISITO_LEGITIMO_PADRAO_INTERNACIONAL');
  const assimetria = classifyMeasure(measure({ hasInternationalStandard: false, acceptanceOfForeignEquivalent: false }), NOW);
  assert.strictEqual(assimetria.classification, 'ASSIMETRIA_TECNICA_PASSIVEL_DE_EQUIVALENCIA');
  const barreira = classifyMeasure(
    measure({ discriminatesAgainstImports: true, hasInternationalStandard: false, proportionalToObjective: false }),
    NOW,
  );
  assert.strictEqual(barreira.classification, 'BARRERA_TECNICA_DISFARCADA_PROTECIONISMO_VERDE');
  assert.ok(barreira.score0to100 < legitimo.score0to100);
  assert.strictEqual(legitimo.withinOmcCommentWindow, true);
  assert.ok(legitimo.daysToDeadline <= 60);
  assert.ok(assimetria.legalBasis.some((b) => b.includes('2.4')));
  assert.ok(barreira.legalBasis.some((b) => b.includes('2.1')));
});

check('dossie: geracao padronizada com hash SHA-256 e markdown', () => {
  const generator = new DossierGenerator();
  const triage = classifyMeasure(measure({ discriminatesAgainstImports: true }), NOW);
  const dossier = generator.build('fiesp-derex', measure({ discriminatesAgainstImports: true }), triage, NOW, 'Siderurgica S.A.');
  assert.match(dossier.dossierId, /^DOSSIER-/);
  assert.match(dossier.dossierHash, /^[0-9a-f]{64}$/);
  const markdown = generator.toMarkdown(dossier);
  assert.ok(markdown.includes('# Dossiê de Defesa Comercial'));
  assert.ok(markdown.includes('Siderurgica S.A.'));
  assert.ok(dossier.sections.length === 5);
});

function dppInput(overrides: Partial<DppInput> = {}): DppInput {
  return {
    tenantSlug: 'corporate-b3',
    issuerOacId: 'OAC-CGCRE-0001',
    productSku: 'ACO-VERDE-01',
    productName: 'Lingote de aço verde',
    ncmCode: '72061010',
    lotId: 'LOTE-2025-06-001',
    originTraceRef: 'CAR-MT-123456/BIOMA-CERRADO',
    traceabilitySource: 'CAR',
    circularity: {
      recycledContentPct: 42,
      repairabilityIndex0to10: 7.5,
      durabilityMonths: 240,
      carbonFootprintTCO2e: '1.84',
    },
    attestations: [
      { scheme: 'ISO 14024', conforms: true, score0to100: 88, evidenceIds: ['EVD-CIRC-LOTE-2025-06-001'] },
      { scheme: 'EU CBAM', conforms: true, score0to100: 91, evidenceIds: ['EVD-ACV-LOTE-2025-06-001'] },
    ],
    sensitivePayload: { formula_quimica: 'C-Fe-Mn-sigiloso', custo_unitario_brl: 'secret' },
    issuedAt: NOW,
    validUntil: '2026-06-01',
    ...overrides,
  };
}

check('DPP: emissao Low-Data com merkleRoot, assinatura e payload sem vazamento', () => {
  const engine = new DigitalProductPassportEngine(SIGNING_KEY);
  const { passport, evidences } = engine.issue(dppInput());
  assert.match(passport.merkleRoot, /^[0-9a-f]{64}$/);
  assert.match(passport.signature, /^[0-9a-f]{64}$/);
  assert.strictEqual(passport.evidenceLeafCount, 4);
  const sensitiveEvidence = evidences.find((e) => e.sensitive);
  assert.ok(sensitiveEvidence);
  const serialized = JSON.stringify(passport);
  assert.ok(!serialized.includes('C-Fe-Mn-sigiloso'));
  assert.ok(!serialized.includes('secret'));
  assert.ok(serialized.includes('circularity'));
  const verification = engine.verify(passport, { expectedIssuerOacId: 'OAC-CGCRE-0001', nowIso: NOW });
  assert.strictEqual(verification.valid, true);
  assert.strictEqual(verification.checks.signatureValid, true);
});

check('DPP: deteccao de adulteracao (merkleRoot e assinatura)', () => {
  const engine = new DigitalProductPassportEngine(SIGNING_KEY);
  const { passport } = engine.issue(dppInput());
  const tamperedRoot = { ...passport, merkleRoot: 'f'.repeat(64) };
  assert.strictEqual(engine.verify(tamperedRoot).valid, false);
  const tamperedCircular = {
    ...passport,
    circularity: { ...passport.circularity, recycledContentPct: 99 },
  };
  assert.strictEqual(engine.verify(tamperedCircular).valid, false);
  const wrongKey = new DigitalProductPassportEngine(() => 'outra-chave');
  assert.strictEqual(wrongKey.verify(passport).valid, false);
  assert.throws(() => engine.issue(dppInput({ circularity: { recycledContentPct: 150, repairabilityIndex0to10: 5, durabilityMonths: 12, carbonFootprintTCO2e: '1' } })), DppVerificationError);
});

check('DPP: prova de Merkle valida e folha sensiveis nao reversivel', () => {
  const engine = new DigitalProductPassportEngine(SIGNING_KEY);
  const { passport, evidences } = engine.issue(dppInput());
  const circ = evidences.find((e) => e.kind === 'CONTEUDO_RECICLADO')!;
  const sens = evidences.find((e) => e.sensitive)!;
  const proofCirc = engine.merkleProof(evidences, circ.evidenceId);
  const proofSens = engine.merkleProof(evidences, sens.evidenceId);
  assert.strictEqual(engine.verifyMerkleProof(circ, proofCirc, passport.merkleRoot), true);
  assert.strictEqual(engine.verifyMerkleProof(sens, proofSens, passport.merkleRoot), true);
  const forgedCirc = { ...circ, declaredValue: '99' };
  assert.strictEqual(engine.verifyMerkleProof(forgedCirc, proofCirc, passport.merkleRoot), false);
});

check('DPP: trilha simplificada PME (autoavaliacao guiada)', () => {
  const engine = new DigitalProductPassportEngine(SIGNING_KEY);
  const complete = engine.guidedSelfAssessment(dppInput(), [
    { questionId: 'Q1-ORIGEM', answer: true, note: 'CAR ativo' },
    { questionId: 'Q2-CONTEUDO-RECICLADO', answer: true, note: '42%' },
    { questionId: 'Q3-REPARABILIDADE', answer: true, note: '7.5' },
    { questionId: 'Q4-DURABILIDADE', answer: false, note: 'sem ensaio' },
  ]);
  assert.strictEqual(complete.eligibleForSimplifiedDpp, true);
  assert.strictEqual(complete.score0to100, 75);
  const incomplete = engine.guidedSelfAssessment(dppInput(), [
    { questionId: 'Q1-ORIGEM', answer: true, note: 'CAR ativo' },
  ]);
  assert.strictEqual(incomplete.eligibleForSimplifiedDpp, false);
  assert.ok(incomplete.missing.includes('Q2-CONTEUDO-RECICLADO'));
});

check('EC 132/2023: cronograma 2026 teste, 2027 CBS plena, 2033 IBS integral', () => {
  const y2026 = ratesForYear(2026).rates;
  assert.deepStrictEqual([y2026.cbsBps, y2026.ibsBps, y2026.phase], [90, 10, 'ANO_TESTE_2026']);
  const y2027 = ratesForYear(2027).rates;
  assert.deepStrictEqual([y2027.cbsBps, y2027.ibsBps, y2027.phase], [880, 0, 'CBS_PLENA_2027']);
  const y2031 = ratesForYear(2031).rates;
  assert.strictEqual(y2031.phase, 'TRANSICAO_IBS_2029_2032');
  assert.strictEqual(y2031.ibsTransitionFactor, 0.3);
  assert.strictEqual(y2031.ibsBps, Math.round((1770 * 3) / 10));
  assert.strictEqual(y2031.icmsIssBps, Math.round((1800 * 7) / 10));
  const y2033 = ratesForYear(2033).rates;
  assert.deepStrictEqual([y2033.cbsBps, y2033.ibsBps, y2033.icmsIssBps], [880, 1770, 0]);
  assert.throws(() => ratesForYear(2024), /ano anterior/);
});

function taxInput(overrides: Partial<TaxSimulationInput> = {}): TaxSimulationInput {
  return {
    tenantSlug: 'fiesp-derex',
    productDescription: 'Lingotes de aço',
    ncmCode: '72061010',
    annualRevenueBrlCents: '100000000000',
    annualExportBrlCents: '40000000000',
    currentIcmsIssBps: 1800,
    impostoSeletivoBps: 300,
    subjectToImpostoSeletivo: true,
    eu: {
      cbamSubject: true,
      embeddedEmissionsTCO2e: 1200,
      euEtsPriceEur: '70',
      eurBrlRate: '5.6',
      eudrEsprSubject: true,
      certificationCostBrlCents: '150000000',
    },
    mercosulEuTariffReductionBps: 400,
    nonCompliance: { fineRiskBrlCents: '1000000000', rejectionProbabilityPct: 12, cargoValueBrlCents: '5000000000' },
    environmentalSealValid: true,
    environmentalSealScheme: 'INMETRO_ISO_14024',
    ...overrides,
  };
}

check('EC 132/2023: simulacao combinada tarifarica + tributaria + CBAM (bigint)', () => {
  const { result, evidenceHash } = simulateEc132Matrix(taxInput());
  assert.match(evidenceHash, /^[0-9a-f]{64}$/);
  assert.deepStrictEqual(result.horizonYears, [2026, 2027, 2029, 2031, 2033]);
  const y2026 = result.perYear[0];
  const y2033 = result.perYear[4];
  assert.strictEqual(y2026.domesticVatBrlCents, ((100000000000n * (90n + 10n + 1800n)) / 10000n).toString());
  assert.strictEqual(y2033.domesticVatBrlCents, ((100000000000n * 880n + 100000000000n * 1770n) / 10000n).toString());
  const cbamExpected = BigInt(Math.round(1200 * 70 * 5.6 * 100)).toString();
  assert.ok(result.perYear.every((y) => y.cbamCostBrlCents === cbamExpected));
  assert.ok(BigInt(result.totals.sealSavingsBrlCents) > 0n);
  assert.ok(result.totals.ebitdaMarginImpactBps > 0);
  const sealed = simulateTaxImpact(taxInput(), [2033]);
  const unsealed = simulateTaxImpact(taxInput({ environmentalSealValid: false }), [2033]);
  assert.ok(BigInt(sealed.perYear[0].impostoSeletivoWithSealBrlCents) < BigInt(unsealed.perYear[0].impostoSeletivoWithSealBrlCents));
  assert.ok(BigInt(sealed.perYear[0].sealSavingsBrlCents) > 0n);
  assert.strictEqual(unsealed.perYear[0].sealSavingsBrlCents, '0');
});

check('chave NF-e Ready: selo valido da reducao do IS e selo vencido indefere', () => {
  const ok = validateTaxEnvironmentalSeal({
    tenantSlug: 'corporate-b3',
    nfEAccessKey: 'NFE-KEY-123',
    sealId: 'SEL-ISO-14024-777',
    scheme: 'INMETRO_ISO_14024',
    sealValidUntil: '2026-06-01',
    nowIso: NOW,
    impostoSeletivoReductionBps: 150,
  });
  assert.strictEqual(ok.eligible, true);
  assert.strictEqual(ok.reductionBps, 150);
  assert.strictEqual(ok.gattArticleIIICompliant, true);
  assert.match(ok.evidenceHash, /^[0-9a-f]{64}$/);
  const expired = validateTaxEnvironmentalSeal({
    tenantSlug: 'corporate-b3',
    nfEAccessKey: 'NFE-KEY-456',
    sealId: 'SEL-OLD',
    scheme: 'ISO_14021_SEL_VERDE',
    sealValidUntil: '2024-01-01',
    nowIso: NOW,
    impostoSeletivoReductionBps: 150,
  });
  assert.strictEqual(expired.eligible, false);
  assert.strictEqual(expired.reductionBps, 0);
  assert.ok(expired.reason.includes('vencido'));
});

check('greenwashing: score prioriza selo inexistente/vencido e gera ordens de inspecao', () => {
  const scanner = new GreenwashingScanner(clock);
  const claims: GreenwashingClaim[] = [
    { claimId: 'CL-1', companyId: 'emp-a', companyName: 'Empresa A', claimType: 'CONTEUDO_RECICLADO', statedValue: '90', statedUnit: '%', referencedSealId: 'SEL-GHOST', channel: 'ROTULO' },
    { claimId: 'CL-2', companyId: 'emp-b', companyName: 'Empresa B', claimType: 'PEGADA_CARBONO', statedValue: '2.0', statedUnit: 'tCO2e', referencedSealId: 'SEL-EXPIRED', channel: 'PUBLICIDADE' },
    { claimId: 'CL-3', companyId: 'emp-c', companyName: 'Empresa C', claimType: 'REPARABILIDADE', statedValue: '8', statedUnit: '0-10', referencedSealId: 'SEL-OK', channel: 'NF_E' },
  ];
  const certs: CertificateRecord[] = [
    { sealId: 'SEL-EXPIRED', scheme: 'ISO 14021', companyId: 'emp-b', metricCoverage: ['PEGADA_CARBONO'], certifiedValue: null, certifiedUnit: null, validUntil: '2024-12-31', issuedByOacId: 'OAC-1' },
    { sealId: 'SEL-OK', scheme: 'ISO 14024', companyId: 'emp-c', metricCoverage: ['REPARABILIDADE'], certifiedValue: '8', certifiedUnit: '0-10', validUntil: '2027-01-01', issuedByOacId: 'OAC-2' },
  ];
  const findings = scanner.scan(claims, certs);
  assert.strictEqual(findings.length, 3);
  const ghost = findings.find((f) => f.claimId === 'CL-1')!;
  assert.strictEqual(ghost.priority, 'IMEDIATA');
  assert.ok(ghost.inconsistencies[0].includes('SEL_INEXISTENTE'));
  assert.ok(ghost.riskScore0to100 >= 70);
  const expired = findings.find((f) => f.claimId === 'CL-2')!;
  assert.ok(expired.riskScore0to100 >= 40);
  const ok = findings.find((f) => f.claimId === 'CL-3')!;
  assert.strictEqual(ok.priority, 'ROTINA');
  assert.strictEqual(scanner.inspectionOrders(findings).length, 2);
  assert.match(ghost.inspectionOrderHash, /^[0-9a-f]{64}$/);
});

check('ESG B3: dataset verificado por OAC e recusa de DPP nao assinado', () => {
  const dppEngine = new DigitalProductPassportEngine(SIGNING_KEY);
  const { passport } = dppEngine.issue(dppInput({ issuerOacId: 'OAC-CGCRE-0002' }));
  const builder = new EsgDatasetBuilder(clock);
  const dataset = builder.build('corporate-b3', 'Metalurgica Listada S.A.', '2025Q2', [passport]);
  assert.match(dataset.datasetId, /^ESGDS-corporate-b3-/);
  assert.deepStrictEqual(dataset.verification.merkleRoots, [passport.merkleRoot]);
  assert.ok(dataset.metrics.some((m) => m.tag === 'esg.scope3.ProductCarbonFootprint.tCO2e'));
  const endpoint = builder.investorEndpoint(dataset);
  assert.strictEqual(endpoint.status, 200);
  assert.strictEqual(endpoint.auditAnchor, dataset.verification.datasetHash);
  const unsigned = { ...passport, signature: '0'.repeat(64), issuerOacId: 'OAC-ROGUE' };
  assert.throws(() => builder.build('corporate-b3', 'X', '2025Q2', [unsigned]), /assinatura de OAC/);
});

check('orquestrador: fluxo completo INMETRO (ingest -> alerts -> triage -> DPP -> tax) + auditoria', () => {
  const registry = new TenantRegistry();
  const orchestrator = new InmetroOrchestrator(registry, SIGNING_KEY, clock);
  const actor = { tenantSlug: 'inmetro-sgt3', role: 'REGULADOR_INMETRO_IPEM' as const, subjectId: 'user-reg-1' };

  const ingest = orchestrator.dispatch(actor, { action: 'regulatory.ingest', source: 'MERCOSUL_SGT3', seed: 9, count: 6 });
  assert.strictEqual(ingest.data.kind, 'INGEST');
  assert.strictEqual((ingest.data as { ingested: number }).ingested, 6);

  const ncms: NcmRegistration[] = [
    { tenantSlug: 'inmetro-sgt3', ncmCode: '44091010', hsHeading: 'HS4409', productDescription: 'Painéis de madeira', supplyChain: 'AGRONEGOCIO', exportVolumeBrlCentsPerYear: '200000000' },
  ];
  const alerts = orchestrator.dispatch(actor, { action: 'regulatory.alerts', ncms });
  assert.strictEqual(alerts.data.kind, 'REGULATORY_ALERTS');

  const dppIssued = orchestrator.dispatch(
    { tenantSlug: 'inmetro-sgt3', role: 'ADMIN_TENANT', subjectId: 'user-admin-1' },
    { action: 'dpp.issue', input: dppInput({ tenantSlug: 'inmetro-sgt3' }) },
  );
  assert.strictEqual(dppIssued.data.kind, 'DPP');
  const passport = (dppIssued.data as { kind: 'DPP'; passport: DigitalProductPassport }).passport;
  const verified = orchestrator.dispatch(actor, { action: 'dpp.verify', passport });
  assert.strictEqual((verified.data as { valid: boolean }).valid, true);

  const tax = orchestrator.dispatch(
    { tenantSlug: 'inmetro-sgt3', role: 'ADMIN_TENANT', subjectId: 'user-admin-1' },
    { action: 'tax.simulate', input: taxInput({ tenantSlug: 'inmetro-sgt3' }) },
  );
  assert.strictEqual(tax.data.kind, 'TAX_SIMULATION');

  const status = orchestrator.verifyAuditChains();
  const inmetroChain = status.find((s) => s.tenantSlug === 'inmetro-sgt3')!;
  assert.strictEqual(inmetroChain.valid, true);
  assert.ok(inmetroChain.length >= 5);
  assert.notStrictEqual(orchestrator.auditChain('inmetro-sgt3').headHash, AUDIT_GENESIS_HASH);
});

check('orquestrador: enforcement de RBAC e de feature flags por tenant', () => {
  const registry = new TenantRegistry();
  const orchestrator = new InmetroOrchestrator(registry, SIGNING_KEY, clock);

  assert.throws(
    () =>
      orchestrator.dispatch(
        { tenantSlug: 'inmetro-sgt3', role: 'INVESTIDOR_READONLY', subjectId: 'inv-1' },
        { action: 'regulatory.ingest', source: 'OMC_TBT', seed: 1, count: 1 },
      ),
    RbacDeniedError,
  );

  assert.throws(
    () =>
      orchestrator.dispatch(
        { tenantSlug: 'ipem-sp-vigilancia', role: 'REGULADOR_INMETRO_IPEM', subjectId: 'ipem-1' },
        { action: 'tax.simulate', input: taxInput() },
      ),
    OrchestratorModuleDisabledError,
  );

  assert.throws(
    () =>
      orchestrator.dispatch(
        { tenantSlug: 'fiesp-derex', role: 'ADMIN_TENANT', subjectId: 'derex-1' },
        { action: 'dpp.issue', input: dppInput({ tenantSlug: 'fiesp-derex' }) },
      ),
    OrchestratorModuleDisabledError,
  );

  const esgOk = orchestrator.dispatch(
    { tenantSlug: 'inmetro-sgt3', role: 'INVESTIDOR_READONLY', subjectId: 'inv-2' },
    { action: 'esg.read' },
  );
  assert.strictEqual(esgOk.data.kind, 'ESG_READ');
});

check('orquestrador: chains de auditoria isoladas por tenant e verificaveis', () => {
  const registry = new TenantRegistry();
  const orchestrator = new InmetroOrchestrator(registry, SIGNING_KEY, clock);
  orchestrator.dispatch(
    { tenantSlug: 'fiesp-derex', role: 'ANALISTA_DEFESA_COMERCIAL', subjectId: 'derex-a' },
    { action: 'complaint.triage', measure: measure(), reporterCompany: 'Industria Associada' },
  );
  orchestrator.dispatch(
    { tenantSlug: 'ipem-sp-vigilancia', role: 'REGULADOR_INMETRO_IPEM', subjectId: 'ipem-b' },
    {
      action: 'greenwashing.scan',
      claims: [
        { claimId: 'CL-F1', companyId: 'emp-z', companyName: 'Z', claimType: 'BENEFICIO_FISCAL_SELO', statedValue: '150', statedUnit: 'bps', referencedSealId: null, channel: 'NF_E' },
      ],
      certificates: [],
    },
  );
  const status = orchestrator.verifyAuditChains();
  assert.deepStrictEqual(
    status.map((s) => s.tenantSlug).sort(),
    ['fiesp-derex', 'ipem-sp-vigilancia'],
  );
  assert.ok(status.every((s) => s.valid && s.length >= 1));
});

console.log('\n=== validate-inmetro: ' + passed + ' ok / ' + failed + ' falha(s) ===');
if (failed > 0) process.exit(1);

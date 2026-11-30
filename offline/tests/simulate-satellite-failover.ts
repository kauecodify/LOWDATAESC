import * as assert from 'node:assert';
import { randomBytes } from 'node:crypto';
import {
  LEO_TARGET_RTT_MS,
  LOCAL_BUFFER_MAX_MS,
  SatelliteLinkManager,
  decompressFinancialPayload,
  compressFinancialPayload,
  LinkChangeEvent
} from '../src/satellite-link-manager';
import {
  DEVICE_SIGNATURE_PREFIX,
  EdgeEscrowEngine,
  OfflineOperationRequest,
  totpAt
} from '../src/edge-escrow-engine';
import {
  MS_PER_DAY,
  PoolYieldAccumulator,
  SignedMonotonicClock
} from '../src/pool-yield-accumulator';
import {
  buildIdempotencyKey,
  CoreSink,
  OfflineJournal,
  OfflineSyncQueue,
  SyncItem
} from '../src/sync-journal';
import { sha256Hex } from '../../dividapublica/src/canonical';

let passed = 0;
const failures: string[] = [];

function step(name: string, run: () => void | Promise<void>): Promise<void> {
  return Promise.resolve()
    .then(run)
    .then(() => {
      passed++;
      console.log('  [OK] ' + name);
    })
    .catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      failures.push(name + ' -> ' + message);
      console.log('  [FALHA] ' + name);
    });
}

const EPOCH_ANCHOR_MS = Date.UTC(2025, 0, 1);
let simulatedNowMs = EPOCH_ANCHOR_MS + 3 * MS_PER_DAY + 12 * 3_600_000;
const clock = (): number => simulatedNowMs;

const TENANT = 'TENANT-EDGE-001';
const ESCROW_POOL = 'ESCROW:POOL:LIQUIDEZ';
const FIBER_FP = DEVICE_SIGNATURE_PREFIX + 'a'.repeat(64);
const LEO_DEVICE_FP = DEVICE_SIGNATURE_PREFIX + 'b'.repeat(64);

const riskLimits = {
  maxPerOperationCents: 50_000_00,
  maxPerWindowCents: 150_000_00,
  windowMs: 3_600_000
};

const journal = new OfflineJournal({ clock: () => new Date(clock()).toISOString() });
const engine = new EdgeEscrowEngine({
  riskLimits,
  escrowCeilingsCents: { [ESCROW_POOL]: 30_000_00 },
  clock
});
const linkManager = new SatelliteLinkManager(
  [
    { id: 'fiber-sp', kind: 'FIBER', maxRttMs: 30, maxJitterMs: 5, maxPacketLossPct: 1, minSnrDb: 0 },
    { id: '5g-sp', kind: 'FIVEG', maxRttMs: 60, maxJitterMs: 15, maxPacketLossPct: 2, minSnrDb: 0 },
    { id: 'leo-sat-1', kind: 'LEO_SAT', maxRttMs: LEO_TARGET_RTT_MS, maxJitterMs: 10, maxPacketLossPct: 3, minSnrDb: 8 },
    { id: 'meo-sat-1', kind: 'MEO_SAT', maxRttMs: 160, maxJitterMs: 25, maxPacketLossPct: 5, minSnrDb: 6 }
  ],
  { clock, degradedThreshold: 2, downThreshold: 2 }
);

const routeEvents: LinkChangeEvent[] = [];
linkManager.on('route-change', (event: LinkChangeEvent) => {
  routeEvents.push(event);
  journal.append('LINK_EVENT', { event: event.type, from: event.from, to: event.to, atMs: event.atMs }, null);
});

const yieldClock = new SignedMonotonicClock({ epochAnchorMs: EPOCH_ANCHOR_MS, clock });
const pool = new PoolYieldAccumulator(
  { dailyRateBps: 5, poolAccountId: ESCROW_POOL, deviceId: 'edge-terminal-01' },
  yieldClock
);

const receipts: Array<{ receipt: ReturnType<EdgeEscrowEngine['processOperation']> }> = [];

function offlineRequest(operationId: string, amountCents: number, occurredAtMs: number, fingerprint: string = LEO_DEVICE_FP): OfflineOperationRequest {
  return {
    operationId,
    tenantId: TENANT,
    kind: 'SPLIT_PAYMENT',
    amountCents,
    escrowAccount: ESCROW_POOL,
    deviceFingerprint: fingerprint,
    totpCode: totpAt('00112233445566778899aabbccddeeff', occurredAtMs),
    occurredAtMs
  };
}

async function main(): Promise<void> {
  console.log('=== LOWDATAESC offline - simulacao E2E de failover satelital e contingencia offline ===');
  console.log('');

  console.log('FASE 0 - Pre-condições: homologacao de dispositivos e funding escrow segregado');

  await step('dispositivo edge homologado (Camada 2) aceito', () => {
    engine.homologateDevice({
      deviceId: 'edge-terminal-01',
      fingerprint: LEO_DEVICE_FP,
      totpSecretHex: '00112233445566778899aabbccddeeff',
      hsmKeyHex: 'ffeeddccbbaa99887766554433221100ffeeddccbbaa99887766554433221100'
    });
    assert.strictEqual(engine.isDeviceHomologated(LEO_DEVICE_FP), true);
  });

  await step('escrow pool fundido com liquidez segregada inteira em centavos', () => {
    engine.creditLocal(ESCROW_POOL, 1_000_000_00, 'funding inicial offline');
    assert.strictEqual(engine.balance(ESCROW_POOL), 1_000_000_00);
    assert.strictEqual(engine.conservationCheck().balanced, true);
  });

  await step('pool de liquidez com principal inteiro em centavos', () => {
    pool.setPrincipalCents(500_000_00);
    assert.strictEqual(pool.principal(), 500_000_00);
  });

  console.log('');
  console.log('FASE A - Queda abrupta da rede terrestre com failover para satelite LEO');

  await step('telemetria basal de todos os enlaces registrada', () => {
    linkManager.ingestTelemetry('FIBER', { rttMs: 8, jitterMs: 1, packetLossPct: 0, snrDb: 40, bandwidthKbps: 1_000_000 });
    linkManager.ingestTelemetry('FIVEG', { rttMs: 18, jitterMs: 6, packetLossPct: 0.2, snrDb: 25, bandwidthKbps: 400_000 });
    linkManager.ingestTelemetry('LEO_SAT', { rttMs: 28, jitterMs: 4, packetLossPct: 0.1, snrDb: 12, bandwidthKbps: 50_000 });
    linkManager.ingestTelemetry('MEO_SAT', { rttMs: 120, jitterMs: 18, packetLossPct: 0.5, snrDb: 10, bandwidthKbps: 20_000 });
    assert.strictEqual(linkManager.getRoute().kind, 'FIBER', 'menor latencia deve vencer: fibra');
  });

  await step('fibra ativa com RTT de 8ms', () => {
    const route = linkManager.ingestTelemetry('FIBER', { rttMs: 8, jitterMs: 1, packetLossPct: 0, snrDb: 40, bandwidthKbps: 1_000_000 });
    assert.strictEqual(route.kind, 'FIBER');
  });

  await step('queda abrupta da fibra comuta para 5G sem queda de sessao', () => {
    linkManager.ingestTelemetry('FIBER', { rttMs: 900, jitterMs: 400, packetLossPct: 100, snrDb: 0, bandwidthKbps: 0 });
    const route = linkManager.ingestTelemetry('FIBER', { rttMs: 900, jitterMs: 400, packetLossPct: 100, snrDb: 0, bandwidthKbps: 0 });
    assert.strictEqual(route.kind, 'FIVEG', 'rota ativa deve migrar para o enlace 5G restante');
  });

  await step('queda do 5G comuta para satelite LEO dentro do alvo de 40ms', () => {
    linkManager.ingestTelemetry('FIVEG', { rttMs: 2000, jitterMs: 900, packetLossPct: 100, snrDb: 0, bandwidthKbps: 0 });
    const route = linkManager.ingestTelemetry('FIVEG', { rttMs: 2000, jitterMs: 900, packetLossPct: 100, snrDb: 0, bandwidthKbps: 0 });
    assert.strictEqual(route.kind, 'LEO_SAT');
    assert.ok((route.rttMs ?? Infinity) <= LEO_TARGET_RTT_MS, 'RTT LEO deve ser <= 40ms');
  });

  await step('transacao processada no enlace LEO e registrada no journal store-and-forward', () => {
    const req = offlineRequest('TX-EDGE-A1', 10_000_00, clock());
    const receipt = engine.processOperation(req);
    assert.strictEqual(engine.verifyReceiptSignature(LEO_DEVICE_FP, receipt), true);
    receipts.push({ receipt });
    journal.append('OFFLINE_OPERATION', {
      operationId: receipt.operationId,
      receiptId: receipt.receiptId,
      amountCents: receipt.amountCents,
      escrowAccount: receipt.escrowAccount,
      deviceFingerprintHash: receipt.deviceFingerprintHash
    }, receipt.operationId);
  });

  console.log('');
  console.log('FASE B - Enlace satelital ativo: latencia e compressao binaria');

  await step('lote financeiro repetitivo comprimido (LZW) reduz bytes no enlace satelital', () => {
    const payload = JSON.stringify({
      tenantId: TENANT,
      batch: 'SETTLE-LEO-B1',
      entries: Array.from({ length: 48 }, (_, i) => ({
        operationId: 'TX-EDGE-B1-' + String(i),
        kind: 'SPLIT_PAYMENT',
        amountCents: 25_000_00,
        escrowAccount: ESCROW_POOL,
        tenantId: TENANT
      }))
    });
    const sealed = linkManager.sealPayload(payload);
    assert.strictEqual(sealed.encoding, 'LZW');
    assert.ok(sealed.wireBytes < sealed.rawBytes, 'bytes no cabo devem reduzir com LZW');
    assert.strictEqual(decompressFinancialPayload(sealed.body), payload);
  });

  await step('payload pequeno e nao compressivel faz fallback RAW com roundtrip fiel', () => {
    const payload = JSON.stringify({ tenantId: TENANT, operationId: 'TX-EDGE-B2', amountCents: 1, nonce: randomBytes(24).toString('hex') });
    const sealed = compressFinancialPayload(payload);
    assert.strictEqual(decompressFinancialPayload(sealed.body), payload);
    assert.ok(sealed.encoding === 'RAW' || sealed.wireBytes < sealed.rawBytes);
  });

  await step('roundtrip de compressao deterministico para payloads repetitivos', () => {
    const payload = JSON.stringify({ ledger: Array.from({ length: 64 }, (_, i) => ({ seq: i, amountCents: 100 })) });
    const sealed = compressFinancialPayload(payload);
    assert.strictEqual(decompressFinancialPayload(sealed.body), payload);
    assert.ok(sealed.wireBytes < sealed.rawBytes);
  });

  await step('buffer local de serializacao abaixo de 2ms', () => {
    const startedAt = process.hrtime.bigint();
    compressFinancialPayload(JSON.stringify({ ops: Array.from({ length: 256 }, (_, i) => ({ op: i })) }));
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    assert.ok(elapsedMs < LOCAL_BUFFER_MAX_MS, 'serializacao local deve levar < 2ms, levou ' + elapsedMs.toFixed(3) + 'ms');
  });

  console.log('');
  console.log('FASE C - Blackout total: modo offline puro com store-and-forward');

  await step('blackout total ativa modo OFFLINE_LOCAL', () => {
    for (let i = 0; i < 2; i++) {
      linkManager.ingestTelemetry('LEO_SAT', { rttMs: 5000, jitterMs: 2000, packetLossPct: 100, snrDb: 2, bandwidthKbps: 0 });
    }
    linkManager.ingestTelemetry('MEO_SAT', { rttMs: 5000, jitterMs: 2000, packetLossPct: 100, snrDb: 1, bandwidthKbps: 0 });
    linkManager.ingestTelemetry('MEO_SAT', { rttMs: 5000, jitterMs: 2000, packetLossPct: 100, snrDb: 1, bandwidthKbps: 0 });
    assert.strictEqual(linkManager.isOffline(), true);
    assert.strictEqual(routeEvents.some((e) => e.type === 'OFFLINE_ENTER'), true);
  });

  await step('operacoes processadas offline com TOTP e assinatura HSM local', () => {
    simulatedNowMs += 5_000;
    for (let i = 1; i <= 3; i++) {
      const req = offlineRequest('TX-EDGE-C' + i, 5_000_00, clock());
      const receipt = engine.processOperation(req);
      assert.strictEqual(engine.verifyReceiptSignature(LEO_DEVICE_FP, receipt), true);
      receipts.push({ receipt });
      journal.append('OFFLINE_OPERATION', {
        operationId: receipt.operationId,
        receiptId: receipt.receiptId,
        amountCents: receipt.amountCents,
        escrowAccount: receipt.escrowAccount,
        deviceFingerprintHash: receipt.deviceFingerprintHash
      }, receipt.operationId);
    }
    assert.strictEqual(receipts.length, 4);
  });

  await step('dispositivo nao homologado rejeitado em modo offline (Zero Trust)', () => {
    assert.throws(() => {
      engine.processOperation(offlineRequest('TX-EDGE-NEG1', 1_000_00, clock(), DEVICE_SIGNATURE_PREFIX + 'c'.repeat(64)));
    }, /DEVICE_NOT_HOMOLOGATED/);
  });

  await step('TOTP invalido rejeitado em modo offline', () => {
    const req = offlineRequest('TX-EDGE-NEG2', 1_000_00, clock());
    assert.throws(() => {
      engine.processOperation({ ...req, totpCode: '000000' });
    }, /TOTP_INVALID/);
  });

  await step('teto por operacao (Camada 5) rejeita valor acima do limite', () => {
    assert.throws(() => {
      engine.processOperation(offlineRequest('TX-EDGE-NEG3', 60_000_00, clock()));
    }, /RISK_LIMIT_PER_OP/);
  });

  await step('teto de liquidez segregada (Camada 6) rejeita exposicao acima do teto', () => {
    assert.throws(() => {
      engine.processOperation(offlineRequest('TX-EDGE-NEG4', 10_000_00, clock()));
    }, /SEGREGATED_LIQUIDITY/);
  });

  await step('conservacao exata de centavos: soma dos saldos = creditos - debitos', () => {
    const conservation = engine.conservationCheck();
    assert.strictEqual(conservation.balanced, true);
    assert.strictEqual(conservation.netCents, 1_000_000_00, 'funding integral permanece no ledger local');
  });

  await step('rendimentos diarios do pool apurados com Proof-of-Relay durante blackout', () => {
    simulatedNowMs += 60_000;
    const relay1 = pool.recordRelay({ packetsRelayed: 120, bytesRelayed: 540_000, linkKind: 'OFFLINE_LOCAL', atMs: clock() });
    assert.strictEqual(relay1.reason, 'OK');
    const settlement1 = pool.accrueDay();
    assert.notStrictEqual(settlement1, null);
    assert.strictEqual(settlement1?.reused, false);
    simulatedNowMs += MS_PER_DAY;
    pool.recordRelay({ packetsRelayed: 200, bytesRelayed: 900_000, linkKind: 'OFFLINE_LOCAL', atMs: clock() });
    const settlement2 = pool.accrueDay();
    assert.notStrictEqual(settlement2, null);
    assert.notStrictEqual(settlement1?.dayIndex, settlement2?.dayIndex, 'dias apurados devem ser distintos');
    journal.append('POOL_YIELD_SETTLE', {
      dayIndex: settlement1?.dayIndex,
      yieldCents: settlement1?.yieldCents,
      attestationHash: settlement1?.attestationHash
    }, 'YIELD-' + String(settlement1?.dayIndex));
    journal.append('POOL_YIELD_SETTLE', {
      dayIndex: settlement2?.dayIndex,
      yieldCents: settlement2?.yieldCents,
      attestationHash: settlement2?.attestationHash
    }, 'YIELD-' + String(settlement2?.dayIndex));
  });

  await step('rendimento diario inteiro em centavos: 500_000_00 * 5bps / 10000', () => {
    const expected = 250_00;
    const total = pool.totalYieldCents();
    assert.strictEqual(total, expected * 2, 'dois dias apurados devem somar 2x rendimento diario');
  });

  await step('dupla apuracao do mesmo dia nao duplica rendimento (idempotencia)', () => {
    const dayIndex = pool.settledDays()[0];
    const before = pool.totalYieldCents();
    const reused = pool.accrueDay(dayIndex);
    assert.strictEqual(reused?.reused, true);
    assert.strictEqual(pool.totalYieldCents(), before, 'total nao pode mudar ao reapurar o mesmo dia');
  });

  await step('dia sem relay suficiente tem rendimento adiado (sem atestacao)', () => {
    simulatedNowMs += MS_PER_DAY;
    const settlement = pool.accrueDay();
    assert.strictEqual(settlement, null, 'sem Proof-of-Relay o dia deve ser adiado');
    assert.ok(pool.deferredDaysCount() >= 1);
  });

  await step('journal append-only com cadeia SHA-256 integridade OK', () => {
    const verify = journal.verify();
    assert.strictEqual(verify.ok, true);
    assert.ok(verify.count > 5);
  });

  await step('checkpoint do relogio monotônico assinado e verificavel e nunca retrocede', () => {
    const cp = yieldClock.checkpoint();
    assert.strictEqual(yieldClock.verifyCheckpoint(cp), true);
    const tampered = { ...cp, dayIndex: cp.dayIndex - 1 };
    assert.strictEqual(yieldClock.verifyCheckpoint(tampered), false);
  });

  console.log('');
  console.log('FASE D - Reconexao: reconciliacao idempotente com o core');

  await step('reconexao do enlace LEO emite OFFLINE_EXIT', () => {
    simulatedNowMs += 30_000;
    linkManager.ingestTelemetry('LEO_SAT', { rttMs: 28, jitterMs: 4, packetLossPct: 0.1, snrDb: 12, bandwidthKbps: 50_000 });
    const route = linkManager.getRoute();
    assert.strictEqual(route.kind, 'LEO_SAT');
    assert.strictEqual(routeEvents.some((e) => e.type === 'OFFLINE_EXIT'), true);
  });

  const queue = new OfflineSyncQueue({ maxAttempts: 3, clock, journal });
  const coreLedger = new Map<string, { receiptHash: string; coreSequence: number }>();
  let coreApplyCalls = 0;
  const coreSink: CoreSink = {
    async apply(item: SyncItem) {
      coreApplyCalls += 1;
      const existing = coreLedger.get(item.idempotencyKey);
      if (existing) {
        return { receiptHash: existing.receiptHash, coreSequence: existing.coreSequence, duplicate: true };
      }
      const receipt = {
        receiptHash: '0x' + sha256Hex('core|' + item.idempotencyKey),
        coreSequence: coreLedger.size + 1,
        duplicate: false
      };
      coreLedger.set(item.idempotencyKey, { receiptHash: receipt.receiptHash, coreSequence: receipt.coreSequence });
      return receipt;
    }
  };

  await step('journal offline enfileirado para sincronizacao com chaves de idempotencia', () => {
    let sequence = 0;
    for (const entry of journal.export()) {
      if (entry.kind !== 'OFFLINE_OPERATION' && entry.kind !== 'POOL_YIELD_SETTLE') continue;
      const nonce = String(entry.sequence);
      const idempotencyKey = buildIdempotencyKey({ tenantId: TENANT, operationId: entry.txId ?? 'J-' + entry.sequence, nonce });
      const outcome = queue.enqueue({
        idempotencyKey,
        kind: entry.kind === 'POOL_YIELD_SETTLE' ? 'YIELD' : 'OPERATION',
        sequence: sequence++,
        payload: { ...entry.payload, journalSequence: entry.sequence, recordHash: entry.recordHash }
      });
      assert.strictEqual(outcome.enqueued, true);
    }
    assert.ok(queue.queueDepth() > 0);
  });

  await step('re-enfileirar as mesmas entradas nao duplica a fila', () => {
    const before = queue.queueDepth();
    for (const entry of journal.export()) {
      if (entry.kind !== 'OFFLINE_OPERATION' && entry.kind !== 'POOL_YIELD_SETTLE') continue;
      queue.enqueue({
        idempotencyKey: buildIdempotencyKey({ tenantId: TENANT, operationId: entry.txId ?? 'J-' + entry.sequence, nonce: String(entry.sequence) }),
        kind: entry.kind === 'POOL_YIELD_SETTLE' ? 'YIELD' : 'OPERATION',
        sequence: entry.sequence,
        payload: { ...entry.payload }
      });
    }
    assert.strictEqual(queue.queueDepth(), before);
  });

  await step('primeira sincronizacao confirma todos os itens com o core', async () => {
    const report = await queue.sync(coreSink);
    assert.strictEqual(report.confirmed, 6, '4 operacoes offline + 2 rendimentos recebidos pelo core');
    assert.strictEqual(report.failed, 0);
    assert.strictEqual(report.queueDepth, 0);
    assert.strictEqual(report.chainOk, true);
  });

  await step('segunda sincronizacao com a mesma fila nao reaplica nada no core', async () => {
    const callsBefore = coreApplyCalls;
    const report = await queue.sync(coreSink);
    assert.strictEqual(report.confirmed, 0, 'nenhum item PENDING restante');
    assert.strictEqual(coreApplyCalls, callsBefore, 'core nao pode ser chamado novamente para itens confirmados');
    assert.strictEqual(coreLedger.size, 6, 'core deve ter recebido exatamente 6 itens una vez cada');
  });

  await step('core recebe cada chave de idempotencia exatamente uma vez', () => {
    const seen = new Set<string>();
    for (const key of coreLedger.keys()) {
      assert.strictEqual(seen.has(key), false, 'chave duplicada no core: ' + key);
      seen.add(key);
    }
    assert.strictEqual(seen.size, 6);
  });

  await step('falha transitoria do core mantem item PENDING sem estado orfao (saga)', async () => {
    const failingSink: CoreSink = {
      async apply() {
        throw new Error('CORE_UNAVAILABLE');
      }
    };
    queue.enqueue({
      idempotencyKey: buildIdempotencyKey({ tenantId: TENANT, operationId: 'TX-EDGE-SAGA', nonce: 'n1' }),
      kind: 'OPERATION',
      sequence: 99,
      payload: { amountCents: 100 }
    });
    const report = await queue.sync(failingSink);
    assert.strictEqual(report.failed, 1);
    const item = queue.itemsByStatus('PENDING').find((i) => i.payload.amountCents === 100);
    assert.notStrictEqual(item, undefined);
    assert.strictEqual(item?.attempts, 1);
    assert.match(item?.lastError ?? '', /CORE_UNAVAILABLE/);
  });

  await step('integridade final da cadeia SHA-256 e conservacao patrimonial global', () => {
    const verify = journal.verify();
    assert.strictEqual(verify.ok, true, 'cadeia do journal nao pode quebrar apos sync');
    const conservation = engine.conservationCheck();
    assert.strictEqual(conservation.balanced, true);
    const debit = receipts.reduce((acc, r) => acc + r.receipt.amountCents, 0);
    assert.strictEqual(
      engine.balance(ESCROW_POOL),
      1_000_000_00 - debit,
      'saldo do pool deve refletir exatamente os debitos offline'
    );
  });

  await step('snapshot Prometheus do modulo offline com metricas estruturadas', () => {
    const linkMetrics = linkManager.toPrometheusText();
    const escrowMetrics = engine.toPrometheusText();
    const yieldMetrics = pool.toPrometheusText();
    const syncMetrics = queue.toPrometheusText();
    assert.match(linkMetrics, /offline_link_active_rtt_ms\{link="LEO_SAT"\} 28/);
    assert.match(linkMetrics, /offline_failover_total [1-9]/);
    assert.match(escrowMetrics, /edge_escrow_operations_processed_total 4/);
    assert.match(escrowMetrics, /edge_escrow_operations_rejected_total\{reason="DEVICE_NOT_HOMOLOGATED"\} 1/);
    assert.match(yieldMetrics, /pool_yield_total_cents\{pool="ESCROW:POOL:LIQUIDEZ"\} 50000/);
    assert.match(syncMetrics, /offline_sync_queue_depth 1/);
    assert.match(syncMetrics, /offline_journal_chain_ok 1/);
  });

  console.log('');
  const snapshot = linkManager.metricsSnapshot();
  console.log('Resumo de telemetria satelital:');
  console.log('  Rota ativa: ' + snapshot.activeLink + ' | RTT: ' + String(snapshot.activeRttMs) + 'ms');
  console.log('  Failovers: ' + String(snapshot.failoverTotal) + ' | Offline enters: ' + String(snapshot.offlineEnterTotal));
  console.log('  Compressao: ' + snapshot.compression.lastEncoding + ' ratio ' + snapshot.compression.lastRatio.toFixed(3));
  console.log('  Rendimento do pool acumulado: ' + String(pool.totalYieldCents()) + ' centavos');
  console.log('  Journal: ' + String(journal.size()) + ' entradas | head: ' + journal.head().slice(0, 18) + '...');
  console.log('');

  if (failures.length > 0) {
    console.error('=== FALHAS (' + String(failures.length) + ') ===');
    for (const f of failures) console.error('  - ' + f);
    process.exit(1);
  }
  console.log('=== ' + String(passed) + ' verificacoes OK: failover satelital e contingencia offline validados ===');
}

main().catch((err: unknown) => {
  console.error('erro fatal na simulacao: ' + (err instanceof Error ? err.stack : String(err)));
  process.exit(1);
});

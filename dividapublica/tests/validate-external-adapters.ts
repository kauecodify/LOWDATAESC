import * as assert from 'node:assert';
import {
  FailClosedHsmSigner, FailClosedKycProvider, FailClosedSelicGateway, FailClosedBehavioralAi
} from '../src/adapters/failclosed-adapters';
import {
  HsmSigner, KycProvider, KycVerdict, SelicSettlementGateway, SelicSettlementOrder,
  SelicSettlementReceipt, BehavioralAiEngine, BehavioralScore, HsmSignature
} from '../src/platform/ports';

let passed = 0;
let failed = 0;

async function check(name: string, fn: () => Promise<void> | void): Promise<void> {
  try {
    await fn();
    passed++;
  } catch (err) {
    failed++;
    console.error('[FALHA] ' + name + ' -> ' + ((err as Error).message || String(err)));
  }
}

const sleep = function (ms: number): Promise<void> {
  return new Promise(function (r) { setTimeout(r, ms); });
};

function flakyHsm(failFirst: number): HsmSigner {
  let remaining = failFirst;
  return {
    sign: async function (): Promise<HsmSignature> {
      if (remaining > 0) { remaining--; await sleep(10); }
      await sleep(200);
      return { keyId: 'k1', algorithm: 'HMAC-SHA256', signatureHex: 'ab'.repeat(32), signedAt: new Date().toISOString() };
    },
    verify: async function (): Promise<boolean> { return true; }
  };
}

async function main(): Promise<void> {
  await check('HSM com timeout de 50ms e fail-closed: nenhuma assinatura nasce de HSM degradado', async function () {
    const signer = new FailClosedHsmSigner(flakyHsm(1), {
      sign: { timeoutMs: 50, failureThreshold: 5, resetTimeoutMs: 5000, circuitLabel: 'hsm.sign' },
      verify: { timeoutMs: 50, failureThreshold: 5, resetTimeoutMs: 5000, circuitLabel: 'hsm.verify' }
    });
    await assert.rejects(signer.sign('payload', 'k1'), /FAIL_CLOSED|hsm\.sign|TIMEOUT|CIRCUIT_OPEN/);
  });

  await check('HSM saudavel assina normalmente', async function () {
    const fast: HsmSigner = {
      sign: async function (): Promise<HsmSignature> {
        return { keyId: 'k1', algorithm: 'HMAC-SHA256', signatureHex: 'ab'.repeat(32), signedAt: new Date().toISOString() };
      },
      verify: async function (): Promise<boolean> { return true; }
    };
    const ok = new FailClosedHsmSigner(fast, {
      sign: { timeoutMs: 50, failureThreshold: 5, resetTimeoutMs: 5000, circuitLabel: 'hsm.sign' },
      verify: { timeoutMs: 50, failureThreshold: 5, resetTimeoutMs: 5000, circuitLabel: 'hsm.verify' }
    });
    const sig = await ok.sign('canonical', 'k1');
    assert.strictEqual(sig.algorithm, 'HMAC-SHA256');
  });

  await check('Selic D-0: rejeicao STN nunca e engolida pelo adapter', async function () {
    const gateway = new FailClosedSelicGateway({
      settleD0: function (): Promise<SelicSettlementReceipt> {
        return Promise.resolve({ txId: 't1', stnProtocol: '', status: 'REJECTED', settledAt: null });
      }
    }, { timeoutMs: 50, failureThreshold: 5, resetTimeoutMs: 5000, circuitLabel: 'selic' });
    await assert.rejects(gateway.settleD0({ txId: 't1', tenant: 'GOV', isin: 'BRSTN', amountCents: 100, operation: 'SPLIT' } as SelicSettlementOrder), /rejeitou|REJECTED/);
  });

  await check('KYC fail-closed: outage do Serasa/Anatel bloqueia em vez de aprovar', async function () {
    const kyc = new FailClosedKycProvider({
      verify: function (): Promise<KycVerdict> {
        return new Promise(function () { void 0; });
      }
    }, { timeoutMs: 30, failureThreshold: 1, resetTimeoutMs: 5000, circuitLabel: 'kyc.verify' });
    await assert.rejects(
      kyc.verify({ tenant: 'T', txId: 't1', deviceFingerprint: 'fp', nationalId: '12345678909' }),
      /FAIL_CLOSED|TIMEOUT|CIRCUIT_OPEN/
    );
  });

  await check('motor de IA comportamental: recomendacao DENY propaga como bloqueio', async function () {
    const ai = new FailClosedBehavioralAi({
      score: function (): Promise<BehavioralScore> {
        return Promise.resolve({ score: 5, model: 'nemotron', recommendedAction: 'DENY', degraded: false, scoredAt: new Date().toISOString() });
      }
    }, { timeoutMs: 50, failureThreshold: 5, resetTimeoutMs: 5000, circuitLabel: 'ai.score' });
    await assert.rejects(ai.score({ tenant: 'T', txId: 't1', deviceFingerprint: 'fp', amountCents: 100 }), /negou/);
  });

  await check('motor de IA comportamental: REVIEW passa com flag degradada visivel', async function () {
    const ai = new FailClosedBehavioralAi({
      score: function (): Promise<BehavioralScore> {
        return Promise.resolve({ score: 70, model: 'nemotron', recommendedAction: 'REVIEW', degraded: true, scoredAt: new Date().toISOString() });
      }
    }, { timeoutMs: 50, failureThreshold: 5, resetTimeoutMs: 5000, circuitLabel: 'ai.score' });
    const verdict = await ai.score({ tenant: 'T', txId: 't1', deviceFingerprint: 'fp', amountCents: 100 });
    assert.strictEqual(verdict.degraded, true);
    assert.strictEqual(verdict.recommendedAction, 'REVIEW');
  });

  if (failed > 0) {
    console.error('EXTERNAL ADAPTER TESTS FALHARAM: ' + passed + ' ok, ' + failed + ' falha(s)');
    process.exit(1);
  }
  console.log('validate-external-adapters.ts OK: ' + passed + ' checks (HSM, Selic D-0, KYC, IA comportamental fail-closed)');
}

main().catch(function (err) {
  console.error(err);
  process.exit(1);
});

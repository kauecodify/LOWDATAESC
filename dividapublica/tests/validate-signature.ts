import * as assert from 'node:assert';
import {
  CanonicalRequest, SignatureValidationError, canonicalRequestString, createRequestSignature,
  hmacReplayChecker, assertFreshNonce, verifyRequestSignature
} from '../src/security/request-signature';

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

const NOW = Date.parse('2025-06-01T12:00:00.000Z');

function baseRequest(body: unknown): CanonicalRequest {
  return {
    method: 'POST',
    path: '/v1/operations/split-d0',
    tenant: 'GOV-BR-STN-01',
    txId: 'tx-0001',
    nonce: 'nonce-abc-123',
    timestamp: '2025-06-01T12:00:00.000Z',
    body: body
  };
}

async function main(): Promise<void> {
  await check('assinatura valida e aceita', async function () {
    const secret = 'segredo-do-gateway';
    const req = baseRequest({ amountCents: 100000, isin: 'BRSTNCLF1RC4' });
    const sig = createRequestSignature(secret, req);
    verifyRequestSignature(secret, req, sig, { nowMs: NOW });
  });

  await check('corpo alterado (mesmo 1 centavo) invalida a assinatura', async function () {
    const secret = 'segredo-do-gateway';
    const req = baseRequest({ amountCents: 100000, isin: 'BRSTNCLF1RC4' });
    const sig = createRequestSignature(secret, req);
    const tampered = baseRequest({ amountCents: 100001, isin: 'BRSTNCLF1RC4' });
    assert.throws(function () {
      verifyRequestSignature(secret, tampered, sig, { nowMs: NOW });
    }, SignatureValidationError);
  });

  await check('timestamp fora da janela de replay e rejeitado (anti-replay)', async function () {
    const secret = 's';
    const req = baseRequest({ a: 1 });
    const sig = createRequestSignature(secret, req);
    assert.throws(function () {
      verifyRequestSignature(secret, req, sig, { nowMs: NOW + 31_000 });
    }, function (err: Error) { return err instanceof SignatureValidationError && err.codeField === 'TIMESTAMP_SKEW'; });
  });

  await check('nonce reutilizado e rejeitado', async function () {
    const replay = hmacReplayChecker('segredo');
    await assertFreshNonce(replay, 'nonce-abc-123', NOW);
    await assert.rejects(
      assertFreshNonce(replay, 'nonce-abc-123', NOW),
      function (err: Error) { return err instanceof SignatureValidationError && err.codeField === 'REPLAYED_NONCE'; }
    );
  });

  await check('prefixo de assinatura desconhecido e rejeitado', async function () {
    assert.throws(function () {
      verifyRequestSignature('s', baseRequest({ a: 1 }), 'MD5:deadbeef', { nowMs: NOW });
    }, function (err: Error) { return err instanceof SignatureValidationError && err.codeField === 'MALFORMED'; });
  });

  await check('canonicalizacao e deterministica sob reordenacao de chaves', async function () {
    const a = baseRequest({ isin: 'X', amountCents: 1, z: [3, 2] });
    const b: CanonicalRequest = {
      method: 'POST', path: '/v1/operations/split-d0', tenant: 'GOV-BR-STN-01', txId: 'tx-0001',
      nonce: 'nonce-abc-123', timestamp: '2025-06-01T12:00:00.000Z', body: { z: [3, 2], amountCents: 1, isin: 'X' }
    };
    assert.strictEqual(canonicalRequestString(a), canonicalRequestString(b));
  });

  if (failed > 0) {
    console.error('SIGNATURE TESTS FALHARAM: ' + passed + ' ok, ' + failed + ' falha(s)');
    process.exit(1);
  }
  console.log('validate-signature.ts OK: ' + passed + ' checks (HMAC timing-safe, anti-replay, canonicalizacao)');
}

main().catch(function (err) {
  console.error(err);
  process.exit(1);
});

import * as assert from 'node:assert';
import { createSafeLogger, maskDeep, maskFreeText, maskValue } from '../src/security/pii-mask';
import { canonicalJson } from '../src/canonical';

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

function captureSink(): { lines: string[]; logger: ReturnType<typeof createSafeLogger> } {
  const lines: string[] = [];
  return { lines: lines, logger: createSafeLogger(function (line) { lines.push(line); }) };
}

check('CPF nunca aparece em texto livre mascarado', function () {
  const out = maskFreeText('cliente 123.456.789-09 aprovado');
  assert.ok(!out.includes('123.456.789-09'), 'CPF plain-text vazou: ' + out);
  assert.ok(out.includes('***.***-09'), out);
});

check('CPF sem pontuacao e mascarado como segredo hex-like', function () {
  const out = maskFreeText('doc 12345678909 ok');
  assert.ok(!out.includes('12345678909'), out);
});

check('chave privada PEM e redigida integralmente', function () {
  const pem = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA7\n-----END RSA PRIVATE KEY-----';
  const out = maskFreeText('assinatura com ' + pem + ' no meio');
  assert.ok(!out.includes('MIIEowIBAAKCAQEA7'));
  assert.ok(out.includes('***PEM_PRIVATE_KEY_REDACTED***'));
});

check('device fingerprint de 32+ hex e mascarado preservando borda', function () {
  const fp = 'a'.repeat(48);
  const out = maskFreeText('fp=' + fp);
  assert.ok(!out.includes(fp));
  assert.ok(out.includes('aaaa***aaaa'));
});

check('maskValue mascara assinatura de dispositivo', function () {
  const out = maskValue('LOWDATAESC-SIG-V2:0123456789abcdef0123456789abcdef');
  assert.ok(!out.includes('0123456789abcdef'), out);
});

check('SafeLogger mascara chaves sensiveis em objetos aninhados', function () {
  const captured = captureSink();
  captured.logger.info('OPERACAO_EXECUTADA', {
    tenant: 'GOV-BR-STN-01',
    txId: 'tx-1',
    actor: {
      cpf: '529.982.247-25',
      deviceSignature: 'LOWDATAESC-SIG-V2:0123456789abcdef0123456789abcdef',
      kycToken: 'KYC-KYB-V2-PGE-SP-1750000000'
    }
  });
  const line = captured.lines[0];
  assert.ok(!line.includes('529.982.247-25'));
  assert.ok(!line.includes('0123456789abcdef'));
  assert.ok(!line.includes('PGE-SP-1750000000'.slice(0, 14)));
  assert.ok(line.includes('GOV-BR-STN-01'));
  assert.ok(line.includes('tx-1'));
});

check('SafeLogger nunca emite payload raw em stdout (ELK-safe)', function () {
  const captured = captureSink();
  const secret = 'MEGASECRET-private-key-material-000000000000000000000000000000';
  captured.logger.error('falha_no_pipeline', { error: new Error('falha com ' + secret), privateKey: secret, biometria: secret });
  const line = captured.lines[0];
  assert.ok(!line.includes('MEGASECRET'), line);
  const parsed = JSON.parse(line) as { event: string; level: string; data: Record<string, unknown> };
  assert.strictEqual(parsed.event, 'falha_no_pipeline');
  assert.strictEqual(parsed.level, 'error');
});

check('maskDeep e recursivo em arrays', function () {
  const out = maskDeep({ list: [{ cpf: '111.444.777-35' }, { ok: 1 }] }) as { list: Array<{ cpf?: string; ok?: number }> };
  assert.ok(!String(out.list[0].cpf).includes('777-35'));
  assert.strictEqual(out.list[1].ok, 1);
});

check('canonicalizacao deterministica: ordem de chaves nao altera hash da requisicao', function () {
  const a = canonicalJson({ method: 'POST', path: '/v1/op', tenant: 'T', txId: 'tx', nonce: 'n', timestamp: '2025-01-01T00:00:00.000Z', body: { z: 1, a: [2, 3] } });
  const b = canonicalJson({ body: { a: [2, 3], z: 1 }, timestamp: '2025-01-01T00:00:00.000Z', nonce: 'n', txId: 'tx', tenant: 'T', path: '/v1/op', method: 'POST' });
  assert.strictEqual(a, b);
});

if (failed > 0) {
  console.error('PII MASK TESTS FALHARAM: ' + passed + ' ok, ' + failed + ' falha(s)');
  process.exit(1);
}
console.log('validate-pii-mask.ts OK: ' + passed + ' checks (CPF, PEM, fingerprint, SafeLogger, canonicalizacao)');

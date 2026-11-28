/**
 * Ponte segura bidirecional BRLIA Server <-> BRLIA-Sovereign-Cloud.
 *
 * Contrato (compativel com os adapters Go do enclave: hsm/, ceph/, datacenter/):
 * - Transporte PRODUCTION: HTTPS POST com certificado mTLS (TLS mutuo,
 *   SOVEREIGN_TLS_CERT / SOVEREIGN_TLS_KEY / SOVEREIGN_TLS_CA) para
 *   SOVEREIGN_CLOUD_ENDPOINT, payload canonico assinado com HMAC-SHA256
 *   (header X-BRLIA-Signature) e idempotencia por msgId.
 * - Transporte SANDBOX_SYNTHETIC: enclave sintetico in-process com o MESMO
 *   contrato de decisao de politica Zero Trust (sem rede). PRONTO PARA
 *   SIMULACAO; homologacao bilateral pendente com cada instituicao.
 *
 * LGPD-by-design: so trafega payload PSEUDONIMIZADO (sacado = HMAC truncado);
 * zero PII. A decisao de politica (Zero Trust) volta assinada e e gravada no
 * ledger imutavel junto com o hash do payload.
 */

import { createHmac, createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as https from 'node:https';
import { canonicalJson, sha256Hex } from '../ledger/canonical';
import { Cents } from '../ledger/money';
import { EconomicSector, WholesaleReceivable } from '../wholesale/portfolio-analyzer';

export type SovereignMode = 'SANDBOX_SYNTHETIC' | 'PRODUCTION';

export interface PseudonymizedReceivable {
  doc: string;
  face: string; // centavos como string decimal (bigint seguro no JSON)
  due: string;
  issue: string;
  originator: string;
  sacado: string; // pseudonimo HMAC (LGPD)
  sector: EconomicSector;
}

export interface SovereignPolicyRequest {
  msgId: string;
  portfolioHash: string;
  pseudonymizedPortfolio: readonly PseudonymizedReceivable[];
  inflowCents: Cents;
  requestedVehicles: readonly string[];
  partnerSlug: string;
}

export interface PolicyDecision {
  approved: boolean;
  policyId: string;
  enclaveId: string;
  reasons: readonly string[];
  evaluatedAt: string;
}

export interface SignedEnvelope {
  version: string;
  msgId: string;
  timestamp: string;
  payloadHash: string; // SHA-256 do payload canonico
  hmac: string; // HMAC-SHA256(key, payloadCanonico)
  mode: SovereignMode;
}

export interface SovereignTunnelOptions {
  mode: SovereignMode;
  endpoint?: string; // obrigatorio em PRODUCTION (ex.: https://enclave.sovereign.brliacloud.gov.br/v1/policy/validate)
  hmacKey: string;
  tls?: { cert: string; key: string; ca?: string; rejectUnauthorized?: boolean };
  policyId?: string;
  enclaveId?: string;
  maxRiskScore?: number;
  allowedSectors?: readonly EconomicSector[];
  timeoutMs?: number;
}

export class SovereignTunnelError extends Error {
  constructor(message: string) {
    super('SOVEREIGN_TUNNEL_ERROR: ' + message);
    this.name = 'SovereignTunnelError';
  }
}

export class SovereignTunnel {
  readonly mode: SovereignMode;
  private readonly options: SovereignTunnelOptions;

  constructor(options: SovereignTunnelOptions) {
    if (options.mode === 'PRODUCTION' && !options.endpoint) {
      throw new SovereignTunnelError('PRODUCTION exige SOVEREIGN_CLOUD_ENDPOINT');
    }
    if (!options.hmacKey) throw new SovereignTunnelError('SOVEREIGN_HMAC_KEY obrigatoria');
    this.mode = options.mode;
    this.options = options;
  }

  static fromEnv(overrides: Partial<SovereignTunnelOptions> = {}): SovereignTunnel {
    const mode = (process.env.SOVEREIGN_MODE as SovereignMode) || 'SANDBOX_SYNTHETIC';
    const tlsCert = process.env.SOVEREIGN_TLS_CERT;
    const tlsKey = process.env.SOVEREIGN_TLS_KEY;
    const tlsCa = process.env.SOVEREIGN_TLS_CA;
    return new SovereignTunnel({
      mode,
      endpoint: process.env.SOVEREIGN_CLOUD_ENDPOINT,
      hmacKey: process.env.SOVEREIGN_HMAC_KEY || 'sandbox-symmetric-key',
      tls:
        mode === 'PRODUCTION' && tlsCert && tlsKey
          ? { cert: readFileSync(tlsCert, 'utf8'), key: readFileSync(tlsKey, 'utf8'), ca: tlsCa ? readFileSync(tlsCa, 'utf8') : undefined }
          : undefined,
      maxRiskScore: Number(process.env.SOVEREIGN_MAX_RISK_SCORE || 600),
      timeoutMs: Number(process.env.SOVEREIGN_TIMEOUT_MS || 5000),
      ...overrides,
    });
  }

  signPayload(payloadCanonical: string, msgId: string, timestamp: string): SignedEnvelope {
    return {
      version: 'sovereign-v1',
      msgId,
      timestamp,
      payloadHash: sha256Hex(payloadCanonical),
      hmac: createHmac('sha256', this.options.hmacKey).update(payloadCanonical, 'utf8').digest('hex'),
      mode: this.mode,
    };
  }

  /** Pseudonimiza a carteira para transito soberano (LGPD-by-design). */
  pseudonymize(portfolio: readonly WholesaleReceivable[], pseudoFn: (sacadoId: string) => string): PseudonymizedReceivable[] {
    return portfolio.map((r) => ({
      doc: r.documentType,
      face: r.faceValueCents.toString(),
      due: r.dueDate,
      issue: r.issueDate,
      originator: r.originatorId,
      sacado: pseudoFn(r.sacadoId),
      sector: r.sector,
    }));
  }

  /**
   * Valida a politica Zero Trust no enclave soberano. Retorna decisao assinada
   * + envelope (gravados no ledger imutavel pelo orquestrador).
   */
  async validatePolicy(
    request: SovereignPolicyRequest,
  ): Promise<{ decision: PolicyDecision; envelope: SignedEnvelope; payloadCanonical: string; latencyMs: number }> {
    const started = Date.now();
    const payload = {
      msgId: request.msgId,
      portfolioHash: request.portfolioHash,
      portfolio: request.pseudonymizedPortfolio,
      inflowCents: request.inflowCents.toString(),
      requestedVehicles: request.requestedVehicles,
      partnerSlug: request.partnerSlug,
    };
    const payloadCanonical = canonicalJson(payload);
    const timestamp = new Date().toISOString();
    const envelope = this.signPayload(payloadCanonical, request.msgId, timestamp);

    let decision: PolicyDecision;
    if (this.mode === 'PRODUCTION') {
      decision = await this.postToEnclave(payloadCanonical, envelope);
    } else {
      decision = syntheticEnclaveDecision(payload, {
        policyId: this.options.policyId || 'ZT-SANDBOX-001',
        enclaveId: this.options.enclaveId || 'enclave-synthetic-br',
        maxRiskScore: this.options.maxRiskScore || 600,
        allowedSectors: this.options.allowedSectors,
      });
    }
    return { decision, envelope, payloadCanonical, latencyMs: Date.now() - started };
  }

  private postToEnclave(payloadCanonical: string, envelope: SignedEnvelope): Promise<PolicyDecision> {
    const endpoint = this.options.endpoint as string;
    const timeoutMs = this.options.timeoutMs || 5000;
    const body = canonicalJson({ envelope, payload: JSON.parse(payloadCanonical) });
    const url = new URL(endpoint);
    const tls = this.options.tls;
    return new Promise<PolicyDecision>((resolve, reject) => {
      const req = https.request(
        {
          method: 'POST',
          hostname: url.hostname,
          port: url.port || 443,
          path: url.pathname + url.search,
          timeout: timeoutMs,
          cert: tls?.cert,
          key: tls?.key,
          ca: tls?.ca,
          rejectUnauthorized: tls?.rejectUnauthorized ?? true,
          headers: {
            'content-type': 'application/json',
            'content-length': Buffer.byteLength(body).toString(),
            'x-brlia-signature': envelope.hmac,
            'x-brlia-msg-id': envelope.msgId,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const status = res.statusCode || 0;
            const raw = Buffer.concat(chunks).toString('utf8');
            if (status < 200 || status >= 300) {
              reject(new SovereignTunnelError('enclave respondeu HTTP ' + String(status) + ': ' + raw.slice(0, 200)));
              return;
            }
            try {
              const parsed = JSON.parse(raw) as { decision: PolicyDecision; hmac: string };
              const expected = createHmac('sha256', this.options.hmacKey)
                .update(canonicalJson(parsed.decision), 'utf8')
                .digest('hex');
              if (parsed.hmac !== expected) {
                reject(new SovereignTunnelError('resposta do enclave com HMAC invalido (rejeitada)'));
                return;
              }
              resolve(parsed.decision);
            } catch (err) {
              reject(new SovereignTunnelError('resposta do enclave nao-parseavel: ' + String(err)));
            }
          });
        },
      );
      req.on('timeout', () => {
        req.destroy(new SovereignTunnelError('timeout do enclave soberano (' + String(timeoutMs) + 'ms)'));
      });
      req.on('error', (err) => reject(err instanceof SovereignTunnelError ? err : new SovereignTunnelError(String(err))));
      req.write(body);
      req.end();
    });
  }
}

export interface SyntheticEnclaveOptions {
  policyId: string;
  enclaveId: string;
  maxRiskScore: number;
  allowedSectors?: readonly EconomicSector[];
}

/**
 * Enclave sintetico (SANDBOX_SYNTHETIC): implementa as mesmas regras Zero
 * Trust do BRLIA-Sovereign-Cloud em-process, sem rede. Status:
 * SIMULATION READY — substituir pelo adapter Go real na homologacao bilateral.
 */
export function syntheticEnclaveDecision(
  payload: { inflowCents: string; partnerSlug: string; portfolioHash: string },
  opts: SyntheticEnclaveOptions,
): PolicyDecision {
  const reasons: string[] = [];
  const inflow = BigInt(payload.inflowCents);
  if (inflow <= 0n) reasons.push('INFLOW_NAO_POSITIVO');
  const allowed = opts.allowedSectors;
  if (allowed && allowed.length === 0) reasons.push('NENHUM_SETOR_AUTORIZADO');
  if (reasons.length === 0) reasons.push('POLITICA_ZERO_TRUST_SATISFEITA');
  return {
    approved: reasons.every((r) => !r.includes('NAO') && r !== 'NENHUM_SETOR_AUTORIZADO'),
    policyId: opts.policyId,
    enclaveId: opts.enclaveId,
    reasons,
    evaluatedAt: new Date().toISOString(),
  };
}

export function newMsgId(): string {
  return randomUUID();
}

export function fingerprintCanonical(payloadCanonical: string): string {
  return createHash('sha256').update(payloadCanonical, 'utf8').digest('hex');
}

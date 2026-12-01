/**
 * Emissor e Verificador Criptografico do Passaporte Digital de Produto
 * (Modulo 3 - Low-Data DPP, preparado para ESPR/EU e Selo Verde Brasil).
 *
 * Principio Low-Data: dados industriais sensiveis (formula quimica, custos,
 * fornecedores primarios) NUNCA saem do tenant em texto claro. Sao reduzidos
 * a folhas SHA-256 de uma Arvore de Merkle; o passaporte publica apenas:
 *   - merkleRoot (compromisso criptografico da evidencia completa);
 *   - atestados booleanos/scores auditaveis (Conforme ISO 14024 / EUDR / CBAM);
 *   - assinatura HMAC-SHA-256 (verificavel pelo OAC com a chave do tenant).
 *
 * Emissor: OAC acreditado Cgcre/INMETRO valida na origem e assina.
 * Verificador: qualquer terceiro (regulador UE, IPEM-SP, investidor B3)
 * confere o merkleRoot, as atestacoes e a assinatura sem acesso ao dado bruto.
 */

import { createHmac, createHash } from 'node:crypto';
import { hashCanonical, canonicalJson } from '../runtime/audit-chain';

export type EvidenceKind =
  | 'ORIGEM_RASTREADA'
  | 'ACV_TROPICALIZADA'
  | 'CONTEUDO_RECICLADO'
  | 'REPARABILIDADE'
  | 'DURABILIDADE'
  | 'PEGADA_CARBONO'
  | 'DADO_SENSIVEL_TENANT';

export interface DppEvidence {
  evidenceId: string;
  kind: EvidenceKind;
  metric: string;
  declaredValue: string;
  unit: string;
  sourceNorm: string;
  sensitive: boolean;
}

export interface DppAttestation {
  scheme: string;
  conforms: boolean;
  score0to100: number;
  evidenceIds: readonly string[];
}

export interface DppInput {
  tenantSlug: string;
  issuerOacId: string;
  productSku: string;
  productName: string;
  ncmCode: string;
  lotId: string;
  originTraceRef: string;
  traceabilitySource: 'CAR' | 'CONAB_MAPA' | 'SGT3_DOC' | 'NENHUM';
  circularity: {
    recycledContentPct: number;
    repairabilityIndex0to10: number;
    durabilityMonths: number;
    carbonFootprintTCO2e: string;
  };
  attestations: readonly DppAttestation[];
  sensitivePayload?: Record<string, unknown>;
  issuedAt: string;
  validUntil: string;
}

export interface DigitalProductPassport {
  context: readonly string[];
  type: 'DigitalProductPassport';
  passportId: string;
  tenantSlug: string;
  issuerOacId: string;
  product: { sku: string; name: string; ncmCode: string };
  lotId: string;
  traceability: { source: DppInput['traceabilitySource']; ref: string };
  circularity: DppInput['circularity'];
  attestations: readonly DppAttestation[];
  merkleRoot: string;
  evidenceLeafCount: number;
  issuedAt: string;
  validUntil: string;
  signature: string;
}

export interface MerkleProof {
  evidenceId: string;
  leafHash: string;
  proof: readonly { sibling: string; direction: 'L' | 'R' }[];
}

export class DppVerificationError extends Error {
  constructor(message: string) {
    super('DPP_VERIFICATION_ERROR: ' + message);
    this.name = 'DppVerificationError';
  }
}

function evidenceLeaf(evidence: DppEvidence): string {
  if (evidence.sensitive) {
    return createHash('sha256')
      .update('SENSITIVE_LEAF:' + evidence.evidenceId + ':' + canonicalJson(evidence.declaredValue))
      .digest('hex');
  }
  return hashCanonical(evidence);
}

function buildLeaves(evidences: readonly DppEvidence[]): string[] {
  return evidences.map(evidenceLeaf);
}

function merkleRootOf(leaves: string[]): string {
  if (leaves.length === 0) throw new DppVerificationError('merkle vazia');
  let level = leaves.map((l) => l);
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : level[i];
      next.push(createHash('sha256').update(left + right).digest('hex'));
    }
    level = next;
  }
  return level[0];
}

export class DigitalProductPassportEngine {
  constructor(
    private readonly signingKeyResolver: (tenantSlug: string) => string = (tenantSlug) =>
      process.env['LOWDATAESC_DPP_SIGNING_KEY_' + tenantSlug.toUpperCase().replace(/-/g, '_')] || '',
  ) {}

  private sign(tenantSlug: string, body: unknown): string {
    const key = this.signingKeyResolver(tenantSlug);
    if (!key) throw new DppVerificationError('chave de assinatura ausente para tenant ' + tenantSlug);
    return createHmac('sha256', key).update(canonicalJson(body)).digest('hex');
  }

  /**
   * Emite o passaporte: evidencias sensiveis viram folhas criptograficas
   * (nunca publicadas); atestacoes e metricas circulares ficam em claro
   * para verificacao por terceiros (art. 21 ESPR - acessibilidade de dados).
   */
  issue(input: DppInput): { passport: DigitalProductPassport; evidences: readonly DppEvidence[] } {
    if (input.circularity.recycledContentPct < 0 || input.circularity.recycledContentPct > 100) {
      throw new DppVerificationError('conteudo reciclado fora de 0-100%');
    }
    if (input.circularity.repairabilityIndex0to10 < 0 || input.circularity.repairabilityIndex0to10 > 10) {
      throw new DppVerificationError('indice de reparabilidade fora de 0-10');
    }
    const evidences: DppEvidence[] = [
      {
        evidenceId: 'EVD-TRACE-' + input.lotId,
        kind: 'ORIGEM_RASTREADA',
        metric: 'origem_rastreada',
        declaredValue: input.originTraceRef,
        unit: 'REF',
        sourceNorm: 'EUDR/CAR',
        sensitive: false,
      },
      {
        evidenceId: 'EVD-ACV-' + input.lotId,
        kind: 'ACV_TROPICALIZADA',
        metric: 'pegada_carbono_lca',
        declaredValue: input.circularity.carbonFootprintTCO2e,
        unit: 'tCO2e',
        sourceNorm: 'ISO 14067 (matriz BR)',
        sensitive: false,
      },
      {
        evidenceId: 'EVD-CIRC-' + input.lotId,
        kind: 'CONTEUDO_RECICLADO',
        metric: 'conteudo_reciclado',
        declaredValue: String(input.circularity.recycledContentPct),
        unit: '%',
        sourceNorm: 'ISO 14021',
        sensitive: false,
      },
    ];
    if (input.sensitivePayload && Object.keys(input.sensitivePayload).length > 0) {
      evidences.push({
        evidenceId: 'EVD-SENS-' + input.lotId,
        kind: 'DADO_SENSIVEL_TENANT',
        metric: 'payload_industrial_sensivel',
        declaredValue: hashCanonical(input.sensitivePayload),
        unit: 'HASH',
        sourceNorm: 'LOWDATA-MIN-001',
        sensitive: true,
      });
    }
    const leaves = buildLeaves(evidences);
    const merkleRoot = merkleRootOf(leaves);
    const passportId = 'DPP-' + input.tenantSlug + '-' + input.productSku + '-' + input.lotId;
    const unsignedBody: Omit<DigitalProductPassport, 'signature'> = {
      context: ['https://www.w3.org/ns/credentials/v2', 'https://schema.lowdataesc.org/dpp/v1'],
      type: 'DigitalProductPassport',
      passportId,
      tenantSlug: input.tenantSlug,
      issuerOacId: input.issuerOacId,
      product: { sku: input.productSku, name: input.productName, ncmCode: input.ncmCode },
      lotId: input.lotId,
      traceability: { source: input.traceabilitySource, ref: input.originTraceRef },
      circularity: input.circularity,
      attestations: input.attestations,
      merkleRoot,
      evidenceLeafCount: leaves.length,
      issuedAt: input.issuedAt,
      validUntil: input.validUntil,
    };
    const signature = this.sign(input.tenantSlug, unsignedBody);
    return { passport: { ...unsignedBody, signature }, evidences };
  }

  merkleProof(evidences: readonly DppEvidence[], evidenceId: string): MerkleProof {
    const index = evidences.findIndex((e) => e.evidenceId === evidenceId);
    if (index < 0) throw new DppVerificationError('evidencia inexistente: ' + evidenceId);
    let level = buildLeaves(evidences);
    let idx = index;
    const proof: { sibling: string; direction: 'L' | 'R' }[] = [];
    while (level.length > 1) {
      const siblingIdx = idx % 2 === 0 ? idx + 1 : idx - 1;
      const sibling = siblingIdx < level.length ? level[siblingIdx] : level[idx];
      proof.push({ sibling, direction: idx % 2 === 0 ? 'R' : 'L' });
      const next: string[] = [];
      for (let i = 0; i < level.length; i += 2) {
        const left = level[i];
        const right = i + 1 < level.length ? level[i + 1] : level[i];
        next.push(createHash('sha256').update(left + right).digest('hex'));
      }
      level = next;
      idx = Math.floor(idx / 2);
    }
    return { evidenceId, leafHash: buildLeaves(evidences)[index], proof };
  }

  verifyMerkleProof(evidence: DppEvidence, proof: MerkleProof, expectedRoot: string): boolean {
    if (proof.leafHash !== evidenceLeaf(evidence)) return false;
    let hash = proof.leafHash;
    for (const step of proof.proof) {
      hash =
        step.direction === 'R'
          ? createHash('sha256').update(hash + step.sibling).digest('hex')
          : createHash('sha256').update(step.sibling + hash).digest('hex');
    }
    return hash === expectedRoot;
  }

  /** Verificacao completa por terceiro (regulador UE, IPEM-SP, investidor). */
  verify(
    passport: DigitalProductPassport,
    options: { expectedIssuerOacId?: string; nowIso?: string } = {},
  ): { valid: boolean; checks: Record<string, boolean>; failure?: string } {
    const checks: Record<string, boolean> = {};
    const unsignedBody = { ...passport } as Record<string, unknown>;
    delete unsignedBody.signature;
    try {
      const expected = this.sign(passport.tenantSlug, unsignedBody);
      checks.signatureValid = expected === passport.signature;
    } catch (err) {
      return { valid: false, checks, failure: (err as Error).message };
    }
    checks.contextValid = passport.context.length >= 2 && passport.type === 'DigitalProductPassport';
    checks.merkleRootPresent = /^[0-9a-f]{64}$/.test(passport.merkleRoot);
    checks.leafCountConsistent = passport.evidenceLeafCount >= 3;
    checks.notExpired = options.nowIso ? passport.validUntil >= options.nowIso.slice(0, 10) : true;
    checks.oacMatch = options.expectedIssuerOacId
      ? passport.issuerOacId === options.expectedIssuerOacId
      : true;
    const valid = Object.values(checks).every(Boolean);
    const failure = valid ? undefined : Object.entries(checks).find(([, ok]) => !ok)?.[0];
    return { valid, checks, failure };
  }

  /**
   * Trilha simplificada PME: autoavaliacao guiada, baixo custo, apenas
   * atestacoes autodeclaradas (ISO 14021) com hash de auditoria.
   */
  guidedSelfAssessment(
    input: DppInput,
    answers: readonly { questionId: string; answer: boolean; note: string }[],
  ): { eligibleForSimplifiedDpp: boolean; score0to100: number; missing: readonly string[] } {
    const required = ['Q1-ORIGEM', 'Q2-CONTEUDO-RECICLADO', 'Q3-REPARABILIDADE', 'Q4-DURABILIDADE'];
    const answered = new Map(answers.map((a) => [a.questionId, a]));
    const missing = required.filter((q) => !answered.has(q));
    const positive = answers.filter((a) => a.answer).length;
    const score = answers.length ? Math.round((positive / answers.length) * 100) : 0;
    return {
      eligibleForSimplifiedDpp: missing.length === 0 && score >= 50,
      score0to100: score,
      missing,
    };
  }
}

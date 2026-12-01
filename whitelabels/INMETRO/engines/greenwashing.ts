/**
 * Motor de Vigilancia de Mercado Anti-Greenwashing (Modulo 5 - IPEM-SP).
 *
 * Cruza alegacoes ambientais publicas (rotulos, campanhas, beneficios
 * fiscais) com certificados validos na base do plano de controle. Gera score
 * de risco 0-100 e ordens de inspecao priorizadas + feedback loop de
 * nao-conformidade (ajuste de normas INMETRO / orientacao preventiva FIESP).
 */

import { hashCanonical } from '../runtime/audit-chain';

export type ClaimType =
  | 'CONTEUDO_RECICLADO'
  | 'PEGADA_CARBONO'
  | 'BENEFICIO_FISCAL_SELO'
  | 'DURABILIDADE'
  | 'REPARABILIDADE';

export interface GreenwashingClaim {
  claimId: string;
  companyId: string;
  companyName: string;
  claimType: ClaimType;
  statedValue: string;
  statedUnit: string;
  referencedSealId: string | null;
  channel: 'ROTULO' | 'PUBLICIDADE' | 'NF_E' | 'RELATORIO_ESG';
}

export interface CertificateRecord {
  sealId: string;
  scheme: string;
  companyId: string;
  metricCoverage: readonly ClaimType[];
  certifiedValue: string | null;
  certifiedUnit: string | null;
  validUntil: string;
  issuedByOacId: string;
}

export type InspectionPriority = 'IMEDIATA' | 'PRIORITARIA' | 'ROTINA';

export interface GreenwashingFinding {
  claimId: string;
  companyId: string;
  riskScore0to100: number;
  priority: InspectionPriority;
  inconsistencies: readonly string[];
  feedbackLoopAction: string;
  inspectionOrderHash: string;
}

export class GreenwashingScanner {
  constructor(private readonly clock: () => string = () => new Date().toISOString()) {}

  private analyzeClaim(claim: GreenwashingClaim, certs: readonly CertificateRecord[], nowIso: string): { score: number; inconsistencies: string[] } {
    const inconsistencies: string[] = [];
    let score = 0;

    const referenced = claim.referencedSealId
      ? certs.find((c) => c.sealId === claim.referencedSealId)
      : undefined;

    if (claim.referencedSealId && !referenced) {
      inconsistencies.push('SEL_INEXISTENTE: selo ' + claim.referencedSealId + ' nao consta na base Cgcre/plataforma');
      score += 70;
    } else if (referenced) {
      if (referenced.validUntil < nowIso.slice(0, 10)) {
        inconsistencies.push('SEL_VENCIDO: certificado valido ate ' + referenced.validUntil);
        score += 70;
      }
      if (referenced.companyId !== claim.companyId) {
        inconsistencies.push('SEL_DE_TERCEIRO: certificado pertence a ' + referenced.companyId);
        score += 50;
      }
      if (!referenced.metricCoverage.includes(claim.claimType)) {
        inconsistencies.push('ESCOPO_DIVERGENTE: selo nao cobre ' + claim.claimType);
        score += 20;
      }
      if (
        referenced.certifiedValue !== null &&
        claim.claimType === 'CONTEUDO_RECICLADO' &&
        Number(claim.statedValue) > Number(referenced.certifiedValue)
      ) {
        inconsistencies.push(
          'VALOR_EXAGERADO: alegado ' + claim.statedValue + claim.statedUnit + ' > certificado ' + referenced.certifiedValue + (referenced.certifiedUnit ?? ''),
        );
        score += 30;
      }
    } else {
      inconsistencies.push('SEL_AUSENTE: alegacao sem certificado de sustentacao');
      score += 25;
    }

    if (claim.claimType === 'BENEFICIO_FISCAL_SELO' && !claim.referencedSealId) {
      inconsistencies.push('BENEFICIO_SEM_SELO: beneficio fiscal IS alegado sem selo valido (EC 132/2023)');
      score += 20;
    }

    return { score: Math.min(100, score), inconsistencies };
  }

  scan(
    claims: readonly GreenwashingClaim[],
    certificates: readonly CertificateRecord[],
  ): readonly GreenwashingFinding[] {
    const nowIso = this.clock();
    return claims
      .map((claim) => {
        const { score, inconsistencies } = this.analyzeClaim(claim, certificates, nowIso);
        const priority: InspectionPriority =
          score >= 70 ? 'IMEDIATA' : score >= 40 ? 'PRIORITARIA' : 'ROTINA';
        const feedbackLoopAction =
          score >= 70
            ? 'Notificacao sanitaria IPEM-SP + ajuste de norma no INMETRO + orientacao preventiva FIESP'
            : score >= 40
              ? 'Pedido de esclarecimento em 15 dias + verificacao documental via OAC'
              : 'Conformidade aparente - monitoramento periodico';
        return {
          claimId: claim.claimId,
          companyId: claim.companyId,
          riskScore0to100: score,
          priority,
          inconsistencies,
          feedbackLoopAction,
          inspectionOrderHash: hashCanonical({
            claimId: claim.claimId,
            score,
            inconsistencies,
            issuedAt: nowIso,
          }),
        };
      })
      .sort((a, b) => b.riskScore0to100 - a.riskScore0to100);
  }

  inspectionOrders(findings: readonly GreenwashingFinding[]): readonly GreenwashingFinding[] {
    return findings.filter((f) => f.priority !== 'ROTINA');
  }
}

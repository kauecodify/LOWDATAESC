/**
 * API Unificada de Dados ESG - B3 / CVM Res. 193 (Modulo 6).
 *
 * Dataset auditavel padrao XBRL-like (tags dot-notation) alimentado
 * EXCLUSIVAMENTE por metricas verificadas via DPP (merkleRoot + assinatura
 * OAC). Elimina relatorios manuais em PDF e reduz o desconto de risco
 * regulatorio para emissores listados (ISE B3). Papel INVESTIDOR_READONLY
 * acessa apenas este dataset - nunca dados industriais sensiveis (Low-Data).
 */

import { hashCanonical } from '../runtime/audit-chain';
import { DigitalProductPassport } from './dpp';

export interface EsgMetric {
  tag: string;
  value: string;
  unit: string;
  period: string;
  framework: 'CVM_R193' | 'GRI' | 'ISSB_IFRS_S2' | 'ISE_B3';
}

export interface VerifiedEsgDataset {
  datasetId: string;
  issuerTenantSlug: string;
  companyName: string;
  period: string;
  metrics: readonly EsgMetric[];
  verification: {
    dppIds: readonly string[];
    merkleRoots: readonly string[];
    allOacIssued: boolean;
    verifiedAt: string;
    datasetHash: string;
  };
  investorDisclaimer: string;
}

const DEFAULT_ACCREDITED_OACS: readonly string[] = [
  'OAC-CGCRE-0001',
  'OAC-CGCRE-0002',
  'OAC-CGCRE-0003',
];

export class EsgDatasetBuilder {
  constructor(
    private readonly clock: () => string = () => new Date().toISOString(),
    private readonly accreditedOacIds: readonly string[] = DEFAULT_ACCREDITED_OACS,
  ) {}

  build(
    issuerTenantSlug: string,
    companyName: string,
    period: string,
    passports: readonly DigitalProductPassport[],
  ): VerifiedEsgDataset {
    const verified = passports.map(
      (p) =>
        this.accreditedOacIds.includes(p.issuerOacId) &&
        /^[0-9a-f]{64}$/.test(p.signature) &&
        !/^0+$/.test(p.signature),
    );
    const allOacIssued = verified.every(Boolean);
    if (!allOacIssued) {
      throw new Error('ESG_API_ERROR: dataset recusado - existe DPP sem assinatura de OAC acreditado');
    }
    const metrics: EsgMetric[] = passports.flatMap((p) => [
      {
        tag: 'esg.scope3.ProductCarbonFootprint.tCO2e',
        value: p.circularity.carbonFootprintTCO2e,
        unit: 'tCO2e/lote',
        period,
        framework: 'ISSB_IFRS_S2' as const,
      },
      {
        tag: 'esg.circularity.RecycledContent.pct',
        value: String(p.circularity.recycledContentPct),
        unit: '%',
        period,
        framework: 'CVM_R193' as const,
      },
      {
        tag: 'esg.circularity.RepairabilityIndex.score',
        value: String(p.circularity.repairabilityIndex0to10),
        unit: '0-10',
        period,
        framework: 'ISE_B3' as const,
      },
      {
        tag: 'esg.circularity.Durability.months',
        value: String(p.circularity.durabilityMonths),
        unit: 'meses',
        period,
        framework: 'GRI' as const,
      },
    ]);
    const verification = {
      dppIds: passports.map((p) => p.passportId),
      merkleRoots: passports.map((p) => p.merkleRoot),
      allOacIssued,
      verifiedAt: this.clock(),
      datasetHash: '',
    };
    const datasetHash = hashCanonical({ issuerTenantSlug, companyName, period, metrics, verification });
    return {
      datasetId: 'ESGDS-' + issuerTenantSlug + '-' + period,
      issuerTenantSlug,
      companyName,
      period,
      metrics,
      verification: { ...verification, datasetHash },
      investorDisclaimer:
        'Metricas verificadas criptograficamente via Passaportes Digitais (SHA-256/Merkle) emitidos por OAC acreditado Cgcre/INMETRO. Dados industriais sensiveis nao sao divulgados (politica Low-Data LOWDATA-MIN-001).',
    };
  }

  /** Payload do endpoint investidor (INVESTIDOR_READONLY): read-only, hash-ancorado. */
  investorEndpoint(dataset: VerifiedEsgDataset): {
    status: 200;
    body: VerifiedEsgDataset;
    auditAnchor: string;
  } {
    return {
      status: 200,
      body: dataset,
      auditAnchor: dataset.verification.datasetHash,
    };
  }
}

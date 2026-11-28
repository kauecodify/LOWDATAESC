/**
 * Porta Hexagonal (Ports & Adapters) do ecossistema whitelabel BRLIA.
 *
 * Interface UNICA IWhitelabelPartnerAdapter para os 30 parceiros (4 grupos).
 * Todo parceiro — independente do metodo de autenticacao ou protocolo —
 * implementa exatamente estes 5 metodos; o engine (engine/src/index.ts)
 * conversa apenas com a porta, nunca com adaptadores concretos.
 *
 * Status por parceiro: 'sandbox' (SIMULATION READY, mocks realistas) ate a
 * homologacao bilateral; 'homologated' (trafego real autorizado).
 */

export type AuthMethod = 'OAUTH2' | 'MTLS' | 'API_KEY';
export type PartnerStatus = 'sandbox' | 'homologated' | 'reserved';
export type PartnerGroup = 'ORIGINADORES' | 'FINTECHS' | 'SUPPLY_CHAIN' | 'BAAS_INFRA';

export interface PartnerAuthConfig {
  method: AuthMethod;
  tokenEndpoint?: string;
  scopes?: readonly string[];
  apiKeyHeader?: string;
  mTLS?: { certPathEnv: string; keyPathEnv: string };
}

export interface RebateTier {
  minMonthlyVolumeCents: string; // bigint em string decimal
  rebateBps: number; // rebate de spread em basis points
}

export interface PartnerGrowthConfig {
  revShareBps: number; // revenue share sobre originação
  cashbackBps: number; // cashback/rebate base
  rebateTiers: readonly RebateTier[];
  webhookUrl: string;
  webhookSecretEnv: string;
}

export interface PartnerConfig {
  slug: string;
  name: string;
  group: PartnerGroup;
  status: PartnerStatus;
  auth: PartnerAuthConfig;
  sandboxEndpoint: string;
  webhookUrl: string;
  growth: PartnerGrowthConfig;
  exposureLimitCents: string; // teto de exposicao do parceiro (bigint string)
  capabilities: readonly string[];
  featureFlags: Readonly<Record<string, boolean>>;
  defaultSector?: string;
}

export interface AuthSession {
  partnerSlug: string;
  method: AuthMethod;
  accessToken?: string;
  expiresAt: string;
  sessionId: string;
  mode: 'SANDBOX_SYNTHETIC' | 'PRODUCTION';
}

export interface IngestResult {
  partnerSlug: string;
  batchId: string;
  accepted: number;
  rejected: number;
  rejections: readonly { receivableId: string; reason: string }[];
  receivedAt: string;
  protocolHash: string; // hash canonico do lote recebido (auditoria)
}

export interface SplitInstruction {
  settlementId: string;
  batchId: string;
  totalCents: bigint;
  splits: readonly {
    pixKey: string; // chave Pix/SPI mascarada em sandbox
    amountCents: bigint;
    accountType: 'CONTA_PAGAMENTO' | 'CONTA_ESCROW' | 'CONTA_CUSTODIA';
    counterparty: string;
  }[];
}

export interface SettlementReceipt {
  settlementId: string;
  status: 'SETTLED' | 'QUEUED' | 'REJECTED';
  spiEndToEndId: string; // identificador end-to-end SPI/Pix
  settledCents: bigint;
  settledAt: string;
  rail: 'PIX_SPI' | 'ESCROW_INTERNAL';
}

export interface AllocationOrder {
  allocationId: string;
  batchId: string;
  vehicle: 'COTA_SENIOR' | 'COTA_SUBORDINADA' | 'ESCROW' | 'RESERVA_LIQUIDEZ';
  amountCents: bigint;
  fidcCnpj: string; // CNPJ do fundo/alvo (sandbox: CNPJ sintetico)
  sector: string;
}

export interface AllocationAck {
  allocationId: string;
  accepted: boolean;
  fidcCnpj: string;
  registeredAt: string;
  confirmationHash: string;
}

export interface GrowthEvent {
  eventType: 'ORIGINATED' | 'CLICK' | 'SIGNUP' | 'CONVERSION' | 'PORTFOLIO_BATCH';
  partnerSlug: string;
  campaignId: string;
  cohortId: string;
  originatedVolumeCents: bigint;
  delinquencyBps?: number; // inadimplencia do cohort (para rebate)
  occurredAt: string;
  metadata?: Readonly<Record<string, string>>;
}

export interface GrowthReceipt {
  eventId: string;
  attribution: {
    partnerSlug: string;
    campaignId: string;
    cohortId: string;
  };
  revenueShareCents: bigint;
  rebateCents: bigint;
  netPayableCents: bigint;
  webhookDispatched: boolean;
  trackedAt: string;
}

export interface IWhitelabelPartnerAdapter {
  readonly partner: PartnerConfig;
  authenticate(): Promise<AuthSession>;
  ingestReceivablesBatch(portfolio: readonly unknown[]): Promise<IngestResult>;
  dispatchSettlement(splitInstruction: SplitInstruction): Promise<SettlementReceipt>;
  syncFidcAllocation(allocationOrder: AllocationOrder): Promise<AllocationAck>;
  trackGrowthEvent(event: GrowthEvent): Promise<GrowthReceipt>;
}

export class AdapterError extends Error {
  readonly partnerSlug: string;
  constructor(partnerSlug: string, message: string) {
    super('ADAPTER_ERROR[' + partnerSlug + ']: ' + message);
    this.name = 'AdapterError';
    this.partnerSlug = partnerSlug;
  }
}

export class PartnerNotHomologatedError extends AdapterError {
  constructor(partnerSlug: string) {
    super(partnerSlug, 'parceiro em status sandbox: trafego real bloqueado ate homologacao bilateral');
    this.name = 'PartnerNotHomologatedError';
  }
}

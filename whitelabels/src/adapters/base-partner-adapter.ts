/**
 * Adaptador base (hexagonal) compartilhado pelos 30 parceiros whitelabel.
 *
 * Implementa mocks realistas de sandbox para os 5 metodos da porta
 * IWhitelabelPartnerAdapter, com determinismo garantido por LCG (sem
 * Math.random), latencia sintetica e protocolos com hash canonico auditavel.
 *
 * STATUS: SANDBOX / SIMULATION READY. Em homologacao bilateral, cada
 * adaptador concreto sobrescreve os hooks `http*` com chamadas REST reais
 * (OAuth2 / mTLS / API Key) contra o sandboxEndpoint do parceiro.
 */

import { createHash, createHmac, randomUUID } from 'node:crypto';
import {
  AdapterError,
  AllocationAck,
  AllocationOrder,
  AuthSession,
  GrowthEvent,
  GrowthReceipt,
  IngestResult,
  PartnerConfig,
  SettlementReceipt,
  SplitInstruction,
} from '../core/adapter-interface';
import { PartnerRegistry } from '../core/partner-registry';
import { canonicalJson, sha256Hex } from '../../../engine/src/ledger/canonical';

export type SandboxLatencyMs = number;

export abstract class BasePartnerAdapter {
  readonly partner: PartnerConfig;
  protected registry: PartnerRegistry;
  protected session: AuthSession | null = null;
  private lcgState: number;

  constructor(partner: PartnerConfig, registry: PartnerRegistry, seed = 0x5f3759df) {
    this.partner = partner;
    this.registry = registry;
    this.lcgState = seed ^ hashSeed(partner.slug);
  }

  /** LCG deterministico (mesmo padrao dos testes do engine). */
  protected nextRandom(): number {
    this.lcgState = (this.lcgState * 1664525 + 1013904223) % 4294967296;
    return this.lcgState / 4294967296;
  }

  protected sandboxLatency(): SandboxLatencyMs {
    return 20 + Math.floor(this.nextRandom() * 120);
  }

  protected guardSandbox(): void {
    if (this.partner.status === 'reserved') {
      throw new AdapterError(this.partner.slug, 'parceiro reservado: integracao ainda nao implementada');
    }
  }

  async authenticate(): Promise<AuthSession> {
    this.guardSandbox();
    const session: AuthSession = {
      partnerSlug: this.partner.slug,
      method: this.partner.auth.method,
      accessToken: this.partner.auth.method === 'API_KEY' ? 'sandbox-key-' + sha256Hex(this.partner.slug).slice(0, 16) : 'oauth2-sandbox-' + randomUUID(),
      expiresAt: new Date(Date.now() + 3600_000).toISOString(),
      sessionId: 'sess-' + randomUUID(),
      mode: 'SANDBOX_SYNTHETIC',
    };
    this.session = session;
    return session;
  }

  protected requireSession(): AuthSession {
    if (!this.session) throw new AdapterError(this.partner.slug, 'authenticate() obrigatorio antes das operacoes');
    return this.session;
  }

  async ingestReceivablesBatch(portfolio: readonly unknown[]): Promise<IngestResult> {
    this.guardSandbox();
    this.requireSession();
    const rejections: { receivableId: string; reason: string }[] = [];
    portfolio.forEach((r, idx) => {
      const rec = r as { id?: string; faceValueCents?: unknown };
      const id = rec?.id ?? 'item-' + String(idx);
      const face = rec?.faceValueCents;
      if (face === undefined || face === null) rejections.push({ receivableId: id, reason: 'FACE_VALUE_AUSENTE' });
      else if (typeof face !== 'bigint' && !/^\d+$/.test(String(face))) rejections.push({ receivableId: id, reason: 'FLOAT_PROIBIDO: valor deve ser bigint/inteiro' });
    });
    const result: IngestResult = {
      partnerSlug: this.partner.slug,
      batchId: 'ing-' + randomUUID(),
      accepted: portfolio.length - rejections.length,
      rejected: rejections.length,
      rejections,
      receivedAt: new Date().toISOString(),
      protocolHash: sha256Hex(canonicalJson({ partner: this.partner.slug, count: portfolio.length })),
    };
    return result;
  }

  async dispatchSettlement(split: SplitInstruction): Promise<SettlementReceipt> {
    this.guardSandbox();
    this.requireSession();
    let total = 0n;
    for (const s of split.splits) {
      if (s.amountCents < 0n) throw new AdapterError(this.partner.slug, 'split negativo');
      total += s.amountCents;
    }
    if (total !== split.totalCents) {
      throw new AdapterError(this.partner.slug, 'splits (' + total.toString() + ') != total (' + split.totalCents.toString() + ')');
    }
    return {
      settlementId: split.settlementId,
      status: 'SETTLED',
      spiEndToEndId: 'E' + sha256Hex(split.settlementId + this.partner.slug).slice(0, 31),
      settledCents: total,
      settledAt: new Date().toISOString(),
      rail: 'PIX_SPI',
    };
  }

  async syncFidcAllocation(order: AllocationOrder): Promise<AllocationAck> {
    this.guardSandbox();
    this.requireSession();
    const limit = this.registry.exposureLimitCents(this.partner.slug);
    if (order.amountCents > limit) {
      throw new AdapterError(this.partner.slug, 'aporte excede limite de exposicao do parceiro');
    }
    return {
      allocationId: order.allocationId,
      accepted: true,
      fidcCnpj: order.fidcCnpj,
      registeredAt: new Date().toISOString(),
      confirmationHash: createHmac('sha256', 'sandbox-fidc-ack').update(canonicalJson(order), 'utf8').digest('hex'),
    };
  }

  async trackGrowthEvent(event: GrowthEvent): Promise<GrowthReceipt> {
    this.guardSandbox();
    this.requireSession();
    const payable = (event.originatedVolumeCents * BigInt(this.partner.growth.revShareBps)) / 10000n;
    return {
      eventId: 'evt-' + randomUUID(),
      attribution: { partnerSlug: event.partnerSlug, campaignId: event.campaignId, cohortId: event.cohortId },
      revenueShareCents: payable,
      rebateCents: 0n,
      netPayableCents: payable,
      webhookDispatched: this.partner.status !== 'homologated' ? false : true,
      trackedAt: new Date().toISOString(),
    };
  }

  /** Hook de homologacao: substituido por REST real por parceiro. */
  protected async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    void body;
    return canonicalJson({ sandbox: true, partner: this.partner.slug, latencyMs: this.sandboxLatency() });
  }
}

function hashSeed(slug: string): number {
  let h = 0;
  for (let i = 0; i < slug.length; i++) h = (h * 31 + slug.charCodeAt(i)) | 0;
  return Math.abs(h) % 2147483647;
}

/**
 * Emissor de telemetria do Engine BRLIA.
 *
 * Envia metricas, hashes e eventos para o enclave soberano atraves do
 * sovereign-tunnel (mesma seguranca: HMAC + pseudonimizacao). Batch
 * encadeado: cada lote carrega o hash do lote anterior (trilha auditavel
 * de telemetria paralela a trilha WORM financeira).
 */

import { Cents } from '../ledger/money';
import { hashCanonical } from '../ledger/canonical';
import { SovereignTunnel } from './sovereign-tunnel';

export interface TelemetryPoint {
  event: string;
  dimensions: Record<string, string>;
  valueMicros?: bigint; // metricas monetarias em micros (evita float)
  at: string;
}

export interface TelemetryBatch {
  batchId: string;
  previousBatchHash: string | null;
  points: readonly TelemetryPoint[];
  batchHash: string;
  mode: string;
}

export interface TrackedHashes {
  portfolioHash: string | null;
  decisionHash: string | null;
  allocationHash: string | null;
  auditHeadHash: string | null;
}

export class TelemetryEmitter {
  private readonly tunnel: SovereignTunnel;
  private readonly buffer: TelemetryPoint[] = [];
  private previousBatchHash: string | null = null;
  private readonly hashes: TrackedHashes = {
    portfolioHash: null,
    decisionHash: null,
    allocationHash: null,
    auditHeadHash: null,
  };

  constructor(tunnel: SovereignTunnel) {
    this.tunnel = tunnel;
  }

  track(event: string, dimensions: Record<string, string>, valueMicros?: bigint): void {
    this.buffer.push({ event, dimensions, valueMicros, at: new Date().toISOString() });
  }

  trackHashes(hashes: Partial<TrackedHashes>): void {
    if (hashes.portfolioHash !== undefined) this.hashes.portfolioHash = hashes.portfolioHash;
    if (hashes.decisionHash !== undefined) this.hashes.decisionHash = hashes.decisionHash;
    if (hashes.allocationHash !== undefined) this.hashes.allocationHash = hashes.allocationHash;
    if (hashes.auditHeadHash !== undefined) this.hashes.auditHeadHash = hashes.auditHeadHash;
  }

  get trackedHashes(): TrackedHashes {
    return { ...this.hashes };
  }

  get pending(): number {
    return this.buffer.length;
  }

  /** Fecha um lote encadeado (batchHash inclui previousBatchHash). */
  flush(batchId: string): TelemetryBatch {
    const points = this.buffer.splice(0, this.buffer.length);
    const batch: TelemetryBatch = {
      batchId,
      previousBatchHash: this.previousBatchHash,
      points,
      batchHash: '',
      mode: this.tunnel.mode,
    };
    batch.batchHash = hashCanonical(batch);
    this.previousBatchHash = batch.batchHash;
    return batch;
  }

  /** Metricas padrao de um fluxo wholesale completo. */
  trackWholesaleFlow(dims: {
    partnerSlug: string;
    batchId: string;
    inflowCents: Cents;
    latencyMs: number;
    approved: boolean;
    redirectCount: number;
  }): void {
    this.track('wholesale_flow', {
      partner: dims.partnerSlug,
      batch: dims.batchId,
      decision: dims.approved ? 'APPROVED' : 'REJECTED',
    }, dims.inflowCents * 100_000_000n);
    this.track('wholesale_latency_ms', { partner: dims.partnerSlug }, BigInt(dims.latencyMs));
    this.track('allocation_redirects', { partner: dims.partnerSlug }, BigInt(dims.redirectCount));
  }
}

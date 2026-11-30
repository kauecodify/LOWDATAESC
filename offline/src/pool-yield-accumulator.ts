import { createHash } from 'node:crypto';

export const MS_PER_DAY = 86_400_000;
export const RELAY_MIN_PACKETS_PER_DAY = 10;
export const PROOF_OF_RELAY_VERSION = 'PORv1';

export type AttestationReason = 'OK' | 'INSUFFICIENT_RELAY' | 'NO_RELAY';

export interface RelaySample {
  packetsRelayed: number;
  bytesRelayed: number;
  linkKind: string;
  atMs: number;
}

export interface RelayAttestation {
  version: string;
  deviceId: string;
  dayIndex: number;
  packetsRelayed: number;
  bytesRelayed: number;
  prevAttestationHash: string;
  attestationHash: string;
  reason: AttestationReason;
  atMs: number;
}

export interface YieldConfig {
  dailyRateBps: number;
  poolAccountId: string;
  deviceId: string;
}

export interface DaySettlement {
  dayIndex: number;
  poolAccountId: string;
  principalCents: number;
  yieldCents: number;
  attestationHash: string;
  settledAtMs: number;
  reused: boolean;
}

export interface MonotonicCheckpoint {
  lastMs: number;
  epochAnchorMs: number;
  dayIndex: number;
  checkpointHash: string;
}

export interface PoolYieldMetricsSnapshot {
  dayIndex: number;
  principalCents: number;
  settledDays: number;
  totalYieldCents: number;
  pendingUnsettledDays: number;
  deferredDays: number;
  relayPacketsTotal: number;
  generatedAtMs: number;
}

export class PoolYieldError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super('[POOL_YIELD] ' + code + ': ' + message);
    this.name = 'PoolYieldError';
    this.code = code;
  }
}

function mulDivFloor(a: number, b: number, d: number): number {
  if (!Number.isInteger(a) || !Number.isInteger(b) || !Number.isInteger(d)) {
    throw new PoolYieldError('NON_INTEGER', 'entradas devem ser inteiras');
  }
  if (d <= 0) throw new PoolYieldError('DIVISOR_INVALID', 'divisor deve ser positivo');
  if (a < 0 || b < 0) throw new PoolYieldError('NEGATIVE', 'entradas devem ser nao negativas');
  const q = (BigInt(a) * BigInt(b)) / BigInt(d);
  if (q > BigInt(Number.MAX_SAFE_INTEGER)) throw new PoolYieldError('OVERFLOW', 'resultado excede MAX_SAFE_INTEGER');
  return Number(q);
}

export class SignedMonotonicClock {
  private lastMs: number;
  private readonly epochAnchorMs: number;
  private readonly clock: () => number;

  constructor(options?: { epochAnchorMs?: number; clock?: () => number }) {
    this.clock = options?.clock ?? (() => Date.now());
    this.epochAnchorMs = options?.epochAnchorMs ?? Date.UTC(2025, 0, 1);
    this.lastMs = this.clock();
  }

  nowMs(): number {
    const wall = this.clock();
    if (wall > this.lastMs) this.lastMs = wall;
    return this.lastMs;
  }

  forceAdvance(deltaMs: number): void {
    if (!Number.isInteger(deltaMs) || deltaMs < 0) {
      throw new PoolYieldError('CLOCK_INVALID', 'deltaMs deve ser inteiro nao negativo');
    }
    this.lastMs += deltaMs;
  }

  dayIndex(): number {
    return Math.floor((this.nowMs() - this.epochAnchorMs) / MS_PER_DAY);
  }

  dayIndexAt(ms: number): number {
    return Math.floor((ms - this.epochAnchorMs) / MS_PER_DAY);
  }

  checkpoint(): MonotonicCheckpoint {
    const lastMs = this.nowMs();
    const dayIndex = this.dayIndex();
    const checkpointHash = createHash('sha256')
      .update(['SMCv1', String(lastMs), String(this.epochAnchorMs), String(dayIndex)].join('|'))
      .digest('hex');
    return { lastMs, epochAnchorMs: this.epochAnchorMs, dayIndex, checkpointHash };
  }

  verifyCheckpoint(cp: MonotonicCheckpoint): boolean {
    const expected = createHash('sha256')
      .update(['SMCv1', String(cp.lastMs), String(cp.epochAnchorMs), String(cp.dayIndex)].join('|'))
      .digest('hex');
    return expected === cp.checkpointHash && cp.dayIndex === Math.floor((cp.lastMs - cp.epochAnchorMs) / MS_PER_DAY);
  }
}

export class PoolYieldAccumulator {
  private readonly config: YieldConfig;
  private readonly clock: SignedMonotonicClock;
  private principalCents = 0;
  private readonly relayByDay = new Map<number, { packets: number; bytes: number; lastAtMs: number }>();
  private readonly attestations = new Map<number, RelayAttestation>();
  private readonly settlements = new Map<number, DaySettlement>();
  private deferredDays = 0;

  constructor(config: YieldConfig, clock: SignedMonotonicClock) {
    if (!Number.isInteger(config.dailyRateBps) || config.dailyRateBps < 0 || config.dailyRateBps > 10_000) {
      throw new PoolYieldError('RATE_INVALID', 'dailyRateBps deve ser inteiro entre 0 e 10000');
    }
    this.config = config;
    this.clock = clock;
  }

  setPrincipalCents(cents: number): void {
    if (!Number.isInteger(cents) || cents < 0 || cents > Number.MAX_SAFE_INTEGER) {
      throw new PoolYieldError('NON_INTEGER_CENTS', 'principal deve ser inteiro nao negativo em centavos');
    }
    this.principalCents = cents;
  }

  principal(): number {
    return this.principalCents;
  }

  currentDayIndex(): number {
    return this.clock.dayIndex();
  }

  recordRelay(sample: RelaySample): RelayAttestation {
    if (!Number.isInteger(sample.packetsRelayed) || sample.packetsRelayed < 0) {
      throw new PoolYieldError('RELAY_INVALID', 'packetsRelayed deve ser inteiro nao negativo');
    }
    if (!Number.isInteger(sample.bytesRelayed) || sample.bytesRelayed < 0) {
      throw new PoolYieldError('RELAY_INVALID', 'bytesRelayed deve ser inteiro nao negativo');
    }
    const dayIndex = this.clock.dayIndexAt(sample.atMs);
    const acc = this.relayByDay.get(dayIndex) ?? { packets: 0, bytes: 0, lastAtMs: 0 };
    acc.packets += sample.packetsRelayed;
    acc.bytes += sample.bytesRelayed;
    if (sample.atMs > acc.lastAtMs) acc.lastAtMs = sample.atMs;
    this.relayByDay.set(dayIndex, acc);
    return this.attestDay(dayIndex);
  }

  attestDay(dayIndex: number): RelayAttestation {
    const acc = this.relayByDay.get(dayIndex);
    const packets = acc ? acc.packets : 0;
    const bytes = acc ? acc.bytes : 0;
    const prev = this.attestations.get(dayIndex - 1);
    const prevHash = prev ? prev.attestationHash : '0x' + '0'.repeat(64);
    const reason: AttestationReason = packets >= RELAY_MIN_PACKETS_PER_DAY ? 'OK' : packets > 0 ? 'INSUFFICIENT_RELAY' : 'NO_RELAY';
    const attestationHash = createHash('sha256')
      .update(
        [
          PROOF_OF_RELAY_VERSION,
          this.config.deviceId,
          String(dayIndex),
          String(packets),
          String(bytes),
          prevHash
        ].join('|')
      )
      .digest('hex');
    const attestation: RelayAttestation = {
      version: PROOF_OF_RELAY_VERSION,
      deviceId: this.config.deviceId,
      dayIndex,
      packetsRelayed: packets,
      bytesRelayed: bytes,
      prevAttestationHash: prevHash,
      attestationHash: '0x' + attestationHash,
      reason,
      atMs: this.clock.nowMs()
    };
    const existing = this.attestations.get(dayIndex);
    if (!existing || existing.packetsRelayed < packets) this.attestations.set(dayIndex, attestation);
    return this.attestations.get(dayIndex) as RelayAttestation;
  }

  accrueDay(dayIndex?: number): DaySettlement | null {
    const target = dayIndex ?? this.clock.dayIndex();
    const existing = this.settlements.get(target);
    if (existing) return { ...existing, reused: true };

    const attestation = this.attestDay(target);
    if (attestation.reason !== 'OK') {
      this.deferredDays += 1;
      return null;
    }
    if (this.principalCents === 0) {
      this.deferredDays += 1;
      return null;
    }
    const yieldCents = mulDivFloor(this.principalCents, this.config.dailyRateBps, 10_000);
    const settlement: DaySettlement = {
      dayIndex: target,
      poolAccountId: this.config.poolAccountId,
      principalCents: this.principalCents,
      yieldCents,
      attestationHash: attestation.attestationHash,
      settledAtMs: this.clock.nowMs(),
      reused: false
    };
    this.settlements.set(target, settlement);
    return settlement;
  }

  hasSettled(dayIndex: number): boolean {
    return this.settlements.has(dayIndex);
  }

  settlement(dayIndex: number): DaySettlement | null {
    const s = this.settlements.get(dayIndex);
    return s ? { ...s, reused: false } : null;
  }

  settledDays(): number[] {
    return Array.from(this.settlements.keys()).sort((a, b) => a - b);
  }

  pendingUnsettledDays(): number[] {
    const pending: number[] = [];
    for (const [dayIndex, att] of this.attestations.entries()) {
      if (att.reason === 'OK' && !this.settlements.has(dayIndex)) pending.push(dayIndex);
    }
    return pending.sort((a, b) => a - b);
  }

  totalYieldCents(): number {
    let total = 0;
    for (const s of this.settlements.values()) total += s.yieldCents;
    return total;
  }

  deferredDaysCount(): number {
    return this.deferredDays;
  }

  metricsSnapshot(): PoolYieldMetricsSnapshot {
    let relayPackets = 0;
    for (const acc of this.relayByDay.values()) relayPackets += acc.packets;
    return {
      dayIndex: this.clock.dayIndex(),
      principalCents: this.principalCents,
      settledDays: this.settlements.size,
      totalYieldCents: this.totalYieldCents(),
      pendingUnsettledDays: this.pendingUnsettledDays().length,
      deferredDays: this.deferredDays,
      relayPacketsTotal: relayPackets,
      generatedAtMs: this.clock.nowMs()
    };
  }

  toPrometheusText(): string {
    const snap = this.metricsSnapshot();
    const lines: string[] = [];
    lines.push('# HELP pool_yield_total_cents Rendimento acumulado do pool em centavos');
    lines.push('# TYPE pool_yield_total_cents gauge');
    lines.push('pool_yield_total_cents{pool="' + this.config.poolAccountId + '"} ' + String(snap.totalYieldCents));
    lines.push('# HELP pool_yield_principal_cents Principal segregado do pool em centavos');
    lines.push('# TYPE pool_yield_principal_cents gauge');
    lines.push('pool_yield_principal_cents{pool="' + this.config.poolAccountId + '"} ' + String(snap.principalCents));
    lines.push('# HELP pool_yield_settled_days Dias de rendimento liquidados com atestacao');
    lines.push('# TYPE pool_yield_settled_days gauge');
    lines.push('pool_yield_settled_days ' + String(snap.settledDays));
    lines.push('# HELP pool_yield_deferred_days Dias adiados por falta de Proof-of-Relay');
    lines.push('# TYPE pool_yield_deferred_days counter');
    lines.push('pool_yield_deferred_days ' + String(snap.deferredDays));
    lines.push('# HELP pool_yield_relay_packets_total Pacotes relayados acumulados');
    lines.push('# TYPE pool_yield_relay_packets_total counter');
    lines.push('pool_yield_relay_packets_total ' + String(snap.relayPacketsTotal));
    return lines.join('\n') + '\n';
  }
}

export function createYieldSettlementPayload(settlement: DaySettlement): Record<string, unknown> {
  return {
    poolAccountId: settlement.poolAccountId,
    dayIndex: settlement.dayIndex,
    principalCents: settlement.principalCents,
    yieldCents: settlement.yieldCents,
    attestationHash: settlement.attestationHash
  };
}

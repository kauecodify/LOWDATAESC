import { EventEmitter } from 'node:events';

export const LEO_TARGET_RTT_MS = 40;
export const MEO_TARGET_RTT_MS = 130;
export const LOCAL_BUFFER_MAX_MS = 2;

export type LinkKind = 'FIBER' | 'FIVEG' | 'LEO_SAT' | 'MEO_SAT';
export type LinkState = 'UP' | 'DEGRADED' | 'DOWN';
export type RouteKind = LinkKind | 'OFFLINE_LOCAL';
export type PayloadEncoding = 'LZW' | 'RAW';

export interface LinkTelemetry {
  rttMs: number;
  jitterMs: number;
  packetLossPct: number;
  snrDb: number;
  bandwidthKbps: number;
  atMs: number;
}

export interface LinkDescriptor {
  id: string;
  kind: LinkKind;
  maxRttMs: number;
  maxJitterMs: number;
  maxPacketLossPct: number;
  minSnrDb: number;
}

export interface LinkRuntime {
  descriptor: LinkDescriptor;
  last: LinkTelemetry | null;
  degradedStreak: number;
  downStreak: number;
}

export interface ActiveRoute {
  linkId: string | null;
  kind: RouteKind;
  rttMs: number | null;
  snrDb: number | null;
  encoding: PayloadEncoding;
}

export interface LinkChangeEvent {
  type: 'FAILOVER' | 'OFFLINE_ENTER' | 'OFFLINE_EXIT';
  from: RouteKind;
  to: RouteKind;
  atMs: number;
}

export interface SealedPayload {
  encoding: PayloadEncoding;
  rawBytes: number;
  wireBytes: number;
  ratio: number;
  body: Buffer;
}

export interface LinkMetricsSnapshot {
  activeLink: RouteKind;
  activeRttMs: number | null;
  failoverTotal: number;
  offlineEnterTotal: number;
  offlineExitTotal: number;
  links: Array<{
    kind: LinkKind;
    state: LinkState;
    rttMs: number | null;
    jitterMs: number | null;
    packetLossPct: number | null;
    snrDb: number | null;
  }>;
  compression: {
    lastEncoding: PayloadEncoding;
    lastRatio: number;
    totalRawBytes: number;
    totalWireBytes: number;
  };
  generatedAtMs: number;
}

export class SatelliteLinkError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super('[SATELLITE_LINK] ' + code + ': ' + message);
    this.name = 'SatelliteLinkError';
    this.code = code;
  }
}

const FLAG_RAW = 0x00;
const FLAG_LZW = 0x01;
const LZW_MAX_CODE = 65536;

function lzwEncode(input: Buffer): Buffer {
  const dict = new Map<string, number>();
  for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i);
  let nextCode = 256;
  const codes: number[] = [];
  let current = '';
  for (let i = 0; i < input.length; i++) {
    const ch = String.fromCharCode(input[i]);
    const candidate = current + ch;
    if (dict.has(candidate)) {
      current = candidate;
      continue;
    }
    const code = dict.get(current);
    if (code === undefined) throw new SatelliteLinkError('LZW_ENCODE', 'codigo ausente no dicionario');
    codes.push(code);
    if (nextCode < LZW_MAX_CODE) dict.set(candidate, nextCode++);
    current = ch;
  }
  if (current.length > 0) {
    const code = dict.get(current);
    if (code === undefined) throw new SatelliteLinkError('LZW_ENCODE', 'codigo final ausente no dicionario');
    codes.push(code);
  }
  const out = Buffer.alloc(codes.length * 2);
  for (let i = 0; i < codes.length; i++) out.writeUInt16LE(codes[i], i * 2);
  return out;
}

function lzwDecode(input: Buffer): Buffer {
  if (input.length % 2 !== 0) throw new SatelliteLinkError('LZW_CORRUPT', 'tamanho de stream invalido');
  const codes: number[] = [];
  for (let i = 0; i < input.length; i += 2) codes.push(input.readUInt16LE(i));
  if (codes.length === 0) return Buffer.alloc(0);
  const dict: string[] = [];
  for (let i = 0; i < 256; i++) dict.push(String.fromCharCode(i));
  const first = codes[0];
  if (first >= dict.length) throw new SatelliteLinkError('LZW_CORRUPT', 'codigo inicial fora do dicionario');
  let prev = dict[first];
  const parts: string[] = [prev];
  for (let i = 1; i < codes.length; i++) {
    const code = codes[i];
    let entry: string;
    if (code < dict.length) entry = dict[code];
    else if (code === dict.length) entry = prev + prev[0];
    else throw new SatelliteLinkError('LZW_CORRUPT', 'codigo fora do dicionario: ' + String(code));
    parts.push(entry);
    if (dict.length < LZW_MAX_CODE) dict.push(prev + entry[0]);
    prev = entry;
  }
  let total = 0;
  for (const p of parts) total += p.length;
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    for (let i = 0; i < p.length; i++) bytes[offset++] = p.charCodeAt(i);
  }
  return Buffer.from(bytes);
}

export function compressFinancialPayload(json: string): SealedPayload {
  const raw = Buffer.from(json, 'utf8');
  const encoded = lzwEncode(raw);
  if (encoded.length > 0 && encoded.length < raw.length) {
    const frame = Buffer.concat([Buffer.from([FLAG_LZW]), encoded]);
    return {
      encoding: 'LZW',
      rawBytes: raw.length,
      wireBytes: frame.length,
      ratio: raw.length === 0 ? 1 : frame.length / raw.length,
      body: frame
    };
  }
  const frame = Buffer.concat([Buffer.from([FLAG_RAW]), raw]);
  return {
    encoding: 'RAW',
    rawBytes: raw.length,
    wireBytes: frame.length,
    ratio: raw.length === 0 ? 1 : frame.length / raw.length,
    body: frame
  };
}

export function decompressFinancialPayload(frame: Buffer): string {
  if (frame.length === 0) throw new SatelliteLinkError('FRAME_EMPTY', 'payload vazio');
  const flag = frame[0];
  const body = frame.subarray(1);
  if (flag === FLAG_RAW) return body.toString('utf8');
  if (flag === FLAG_LZW) return lzwDecode(body).toString('utf8');
  throw new SatelliteLinkError('UNKNOWN_ENCODING', 'flag de encoding desconhecida: ' + String(flag));
}

export interface LinkManagerOptions {
  degradedThreshold: number;
  downThreshold: number;
  clock: () => number;
}

const DEFAULT_OPTIONS: LinkManagerOptions = {
  degradedThreshold: 2,
  downThreshold: 2,
  clock: () => Date.now()
};

export class SatelliteLinkManager extends EventEmitter {
  private readonly runtime = new Map<LinkKind, LinkRuntime>();
  private readonly options: LinkManagerOptions;
  private route: ActiveRoute;
  private failoverTotal = 0;
  private offlineEnterTotal = 0;
  private offlineExitTotal = 0;
  private lastEncoding: PayloadEncoding = 'RAW';
  private lastRatio = 1;
  private totalRawBytes = 0;
  private totalWireBytes = 0;

  constructor(links: readonly LinkDescriptor[], options?: Partial<LinkManagerOptions>) {
    super();
    this.options = { ...DEFAULT_OPTIONS, ...options };
    this.route = { linkId: null, kind: 'OFFLINE_LOCAL', rttMs: null, snrDb: null, encoding: 'RAW' };
    for (const descriptor of links) this.registerLink(descriptor);
  }

  registerLink(descriptor: LinkDescriptor): void {
    if (this.runtime.has(descriptor.kind)) {
      throw new SatelliteLinkError('DUPLICATE_LINK', 'link ja registrado: ' + descriptor.kind);
    }
    this.runtime.set(descriptor.kind, { descriptor, last: null, degradedStreak: 0, downStreak: 0 });
  }

  ingestTelemetry(kind: LinkKind, sample: Omit<LinkTelemetry, 'atMs'>): ActiveRoute {
    const rt = this.runtime.get(kind);
    if (!rt) throw new SatelliteLinkError('UNKNOWN_LINK', 'link nao registrado: ' + kind);
    const atMs = this.options.clock();
    const telemetry: LinkTelemetry = { ...sample, atMs };
    assertTelemetry(telemetry);
    rt.last = telemetry;
    this.evaluate(atMs);
    return { ...this.route };
  }

  private classify(rt: LinkRuntime): LinkState {
    const t = rt.last;
    if (!t) return 'DOWN';
    const d = rt.descriptor;
    if (t.packetLossPct >= 100) return 'DOWN';
    if (t.snrDb < d.minSnrDb - 10) return 'DOWN';
    const degraded =
      t.rttMs > d.maxRttMs ||
      t.jitterMs > d.maxJitterMs ||
      t.packetLossPct > d.maxPacketLossPct ||
      t.snrDb < d.minSnrDb;
    return degraded ? 'DEGRADED' : 'UP';
  }

  private evaluate(nowMs: number): void {
    let best: { rt: LinkRuntime; state: LinkState } | null = null;
    for (const rt of this.runtime.values()) {
      const state = this.classify(rt);
      if (state === 'UP') rt.degradedStreak = 0;
      else rt.degradedStreak += 1;
      rt.downStreak = state === 'DOWN' ? rt.downStreak + 1 : 0;
      if (state !== 'UP') continue;
      if (!best || (rt.last as LinkTelemetry).rttMs < (best.rt.last as LinkTelemetry).rttMs) {
        best = { rt, state };
      }
    }

    let allDown = true;
    for (const rt of this.runtime.values()) {
      if (this.classify(rt) !== 'DOWN') allDown = false;
    }

    let next: ActiveRoute;
    if (best) {
      const t = best.rt.last as LinkTelemetry;
      next = {
        linkId: best.rt.descriptor.id,
        kind: best.rt.descriptor.kind,
        rttMs: t.rttMs,
        snrDb: t.snrDb,
        encoding: this.route.encoding
      };
    } else if (allDown || this.totalUsableDownStreak() >= this.options.downThreshold) {
      next = { linkId: null, kind: 'OFFLINE_LOCAL', rttMs: null, snrDb: null, encoding: this.route.encoding };
    } else {
      next = { ...this.route };
    }

    if (next.kind !== this.route.kind) {
      const event: LinkChangeEvent = { type: 'FAILOVER', from: this.route.kind, to: next.kind, atMs: nowMs };
      if (next.kind === 'OFFLINE_LOCAL') {
        event.type = 'OFFLINE_ENTER';
        this.offlineEnterTotal += 1;
      } else if (this.route.kind === 'OFFLINE_LOCAL') {
        event.type = 'OFFLINE_EXIT';
        this.offlineExitTotal += 1;
      } else {
        this.failoverTotal += 1;
      }
      this.route = next;
      this.emit('route-change', event);
      return;
    }
    this.route = next;
  }

  private totalUsableDownStreak(): number {
    let max = 0;
    for (const rt of this.runtime.values()) {
      if (rt.downStreak > max) max = rt.downStreak;
    }
    return max;
  }

  getRoute(): ActiveRoute {
    return { ...this.route };
  }

  isOffline(): boolean {
    return this.route.kind === 'OFFLINE_LOCAL';
  }

  setEncoding(encoding: PayloadEncoding): void {
    this.route = { ...this.route, encoding };
  }

  sealPayload(json: string): SealedPayload {
    const sealed = compressFinancialPayload(json);
    this.lastEncoding = sealed.encoding;
    this.lastRatio = sealed.ratio;
    this.totalRawBytes += sealed.rawBytes;
    this.totalWireBytes += sealed.wireBytes;
    this.setEncoding(sealed.encoding);
    return sealed;
  }

  linkState(kind: LinkKind): LinkState {
    const rt = this.runtime.get(kind);
    if (!rt) throw new SatelliteLinkError('UNKNOWN_LINK', 'link nao registrado: ' + kind);
    return this.classify(rt);
  }

  metricsSnapshot(): LinkMetricsSnapshot {
    const links: LinkMetricsSnapshot['links'] = [];
    for (const rt of this.runtime.values()) {
      const state = this.classify(rt);
      links.push({
        kind: rt.descriptor.kind,
        state,
        rttMs: rt.last ? rt.last.rttMs : null,
        jitterMs: rt.last ? rt.last.jitterMs : null,
        packetLossPct: rt.last ? rt.last.packetLossPct : null,
        snrDb: rt.last ? rt.last.snrDb : null
      });
    }
    return {
      activeLink: this.route.kind,
      activeRttMs: this.route.rttMs,
      failoverTotal: this.failoverTotal,
      offlineEnterTotal: this.offlineEnterTotal,
      offlineExitTotal: this.offlineExitTotal,
      links,
      compression: {
        lastEncoding: this.lastEncoding,
        lastRatio: this.lastRatio,
        totalRawBytes: this.totalRawBytes,
        totalWireBytes: this.totalWireBytes
      },
      generatedAtMs: this.options.clock()
    };
  }

  toPrometheusText(): string {
    const snap = this.metricsSnapshot();
    const lines: string[] = [];
    lines.push('# HELP offline_link_rtt_ms RTT atual por enlace');
    lines.push('# TYPE offline_link_rtt_ms gauge');
    for (const l of snap.links) {
      lines.push('offline_link_rtt_ms{link="' + l.kind + '",state="' + l.state + '"} ' + (l.rttMs === null ? 'NaN' : String(l.rttMs)));
    }
    lines.push('# HELP offline_link_active_rtt_ms RTT do enlace ativo');
    lines.push('# TYPE offline_link_active_rtt_ms gauge');
    lines.push('offline_link_active_rtt_ms{link="' + snap.activeLink + '"} ' + (snap.activeRttMs === null ? 'NaN' : String(snap.activeRttMs)));
    lines.push('# HELP offline_failover_total Total de comutacoes de enlace');
    lines.push('# TYPE offline_failover_total counter');
    lines.push('offline_failover_total ' + String(snap.failoverTotal));
    lines.push('# HELP offline_offline_enter_total Entradas em modo offline puro');
    lines.push('# TYPE offline_offline_enter_total counter');
    lines.push('offline_offline_enter_total ' + String(snap.offlineEnterTotal));
    lines.push('# HELP offline_offline_exit_total Saidas do modo offline puro');
    lines.push('# TYPE offline_offline_exit_total counter');
    lines.push('offline_offline_exit_total ' + String(snap.offlineExitTotal));
    lines.push('# HELP offline_compression_ratio Ratio do ultimo payload selado');
    lines.push('# TYPE offline_compression_ratio gauge');
    lines.push('offline_compression_ratio{encoding="' + snap.compression.lastEncoding + '"} ' + snap.compression.lastRatio.toFixed(4));
    lines.push('offline_compression_raw_bytes_total ' + String(snap.compression.totalRawBytes));
    lines.push('offline_compression_wire_bytes_total ' + String(snap.compression.totalWireBytes));
    return lines.join('\n') + '\n';
  }
}

function assertTelemetry(t: LinkTelemetry): void {
  const fields: Array<[string, number, number]> = [
    ['rttMs', t.rttMs, 0],
    ['jitterMs', t.jitterMs, 0],
    ['packetLossPct', t.packetLossPct, 0],
    ['snrDb', t.snrDb, -100],
    ['bandwidthKbps', t.bandwidthKbps, 0]
  ];
  for (const [name, value, min] of fields) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
      throw new SatelliteLinkError('TELEMETRY_INVALID', name + ' invalido: ' + String(value));
    }
  }
  if (t.packetLossPct > 100) throw new SatelliteLinkError('TELEMETRY_INVALID', 'packetLossPct > 100');
}

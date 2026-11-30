import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const TOTP_STEP_MS = 30_000;
export const TOTP_WINDOW_STEPS = 1;
export const TOTP_DIGITS = 6;
export const DEVICE_SIGNATURE_PREFIX = 'LOWDATAESC-EDGE-V1:';

export type OfflineOperationKind =
  | 'SPLIT_PAYMENT'
  | 'ESCROW_AMORTIZATION'
  | 'POOL_YIELD_SETTLE'
  | 'TRANSFER';

export interface HomologatedDevice {
  deviceId: string;
  fingerprint: string;
  totpSecretHex: string;
  hsmKeyHex: string;
}

export interface OfflineOperationRequest {
  operationId: string;
  tenantId: string;
  kind: OfflineOperationKind;
  amountCents: number;
  escrowAccount: string;
  deviceFingerprint: string;
  totpCode: string;
  occurredAtMs: number;
}

export interface RiskLimits {
  maxPerOperationCents: number;
  maxPerWindowCents: number;
  windowMs: number;
}

export interface OfflineEscrowEntry {
  atMs: number;
  operationId: string | null;
  account: string;
  direction: 'DEBIT' | 'CREDIT';
  amountCents: number;
  memo: string;
}

export interface SignedReceipt {
  receiptId: string;
  operationId: string;
  kind: OfflineOperationKind;
  tenantId: string;
  amountCents: number;
  escrowAccount: string;
  occurredAtMs: number;
  validatedAtMs: number;
  deviceFingerprintHash: string;
  totpStep: number;
  signatureHex: string;
}

export interface OfflineRiskDecision {
  approved: boolean;
  checks: Array<{ name: string; passed: boolean }>;
}

export interface EdgeEscrowMetricsSnapshot {
  operationsProcessed: number;
  operationsRejected: number;
  rejectedByReason: Record<string, number>;
  accounts: Array<{ account: string; balanceCents: number }>;
  windowExposureByTenant: Record<string, number>;
  generatedAtMs: number;
}

export class EdgeEscrowError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super('[EDGE_ESCROW] ' + code + ': ' + message);
    this.name = 'EdgeEscrowError';
    this.code = code;
  }
}

export function totpAt(secretHex: string, atMs: number, stepMs: number = TOTP_STEP_MS, digits: number = TOTP_DIGITS): string {
  const counter = Math.floor(atMs / stepMs);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha256', Buffer.from(secretHex, 'hex')).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    (((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3]) %
    10 ** digits;
  return code.toString().padStart(digits, '0');
}

export function fingerprintHash(fingerprint: string): string {
  return createHash('sha256').update(fingerprint, 'utf8').digest('hex');
}

export interface EdgeEscrowOptions {
  riskLimits: RiskLimits;
  escrowCeilingsCents: Record<string, number>;
  clock?: () => number;
}

export class EdgeEscrowEngine {
  private readonly devices = new Map<string, HomologatedDevice>();
  private readonly balances = new Map<string, number>();
  private readonly ceilings = new Map<string, number>();
  private readonly ledger: OfflineEscrowEntry[] = [];
  private readonly riskLimits: RiskLimits;
  private readonly clock: () => number;
  private operationsProcessed = 0;
  private operationsRejected = 0;
  private readonly rejectedByReason = new Map<string, number>();
  private readonly tenantWindowOps = new Map<string, Array<{ atMs: number; amountCents: number }>>();

  constructor(options: EdgeEscrowOptions) {
    this.riskLimits = options.riskLimits;
    this.clock = options.clock ?? (() => Date.now());
    for (const [account, ceiling] of Object.entries(options.escrowCeilingsCents)) {
      this.assertCents(ceiling);
      this.ceilings.set(account, ceiling);
      this.balances.set(account, 0);
    }
  }

  homologateDevice(device: HomologatedDevice): void {
    if (!device.deviceId) throw new EdgeEscrowError('DEVICE_INVALID', 'deviceId obrigatorio');
    if (!device.fingerprint.startsWith(DEVICE_SIGNATURE_PREFIX)) {
      throw new EdgeEscrowError('DEVICE_INVALID', 'fingerprint deve iniciar com ' + DEVICE_SIGNATURE_PREFIX);
    }
    const hex = device.fingerprint.slice(DEVICE_SIGNATURE_PREFIX.length);
    if (!/^[0-9a-f]{32,64}$/.test(hex)) {
      throw new EdgeEscrowError('DEVICE_INVALID', 'corpo do fingerprint deve ser hex de 32 a 64 caracteres');
    }
    if (!/^[0-9a-f]{16,128}$/.test(device.totpSecretHex)) {
      throw new EdgeEscrowError('DEVICE_INVALID', 'totpSecretHex invalido');
    }
    if (!/^[0-9a-f]{16,128}$/.test(device.hsmKeyHex)) {
      throw new EdgeEscrowError('DEVICE_INVALID', 'hsmKeyHex invalido');
    }
    this.devices.set(device.fingerprint, { ...device });
  }

  isDeviceHomologated(fingerprint: string): boolean {
    return this.devices.has(fingerprint);
  }

  homologatedDevices(): string[] {
    return Array.from(this.devices.keys());
  }

  creditLocal(account: string, amountCents: number, memo: string): number {
    this.assertCents(amountCents);
    if (!this.balances.has(account)) this.balances.set(account, 0);
    const before = this.balances.get(account) as number;
    const after = before + amountCents;
    if (after > Number.MAX_SAFE_INTEGER) throw new EdgeEscrowError('OVERFLOW', 'saldo excede MAX_SAFE_INTEGER');
    this.balances.set(account, after);
    this.ledger.push({
      atMs: this.clock(),
      operationId: null,
      account,
      direction: 'CREDIT',
      amountCents,
      memo
    });
    return after;
  }

  balance(account: string): number {
    return this.balances.get(account) ?? 0;
  }

  ledgerSize(): number {
    return this.ledger.length;
  }

  conservationCheck(): {
    totalDebitsCents: number;
    totalCreditsCents: number;
    netCents: number;
    balancesSumCents: number;
    balanced: boolean;
  } {
    let debits = 0;
    let credits = 0;
    for (const e of this.ledger) {
      if (e.direction === 'DEBIT') debits += e.amountCents;
      else credits += e.amountCents;
    }
    let balancesSum = 0;
    for (const b of this.balances.values()) balancesSum += b;
    const net = credits - debits;
    return {
      totalDebitsCents: debits,
      totalCreditsCents: credits,
      netCents: net,
      balancesSumCents: balancesSum,
      balanced: balancesSum === net
    };
  }

  processOperation(req: OfflineOperationRequest): SignedReceipt {
    const validatedAtMs = this.clock();
    try {
      this.assertRequestShape(req);
      this.assertZeroTrust(req, validatedAtMs);
      this.assertRiskLimits(req, validatedAtMs);
      const receipt = this.applyOperation(req, validatedAtMs);
      this.operationsProcessed += 1;
      this.registerWindowExposure(req, validatedAtMs);
      return receipt;
    } catch (err) {
      this.operationsRejected += 1;
      const code = err instanceof EdgeEscrowError ? err.code : 'INTERNAL';
      this.rejectedByReason.set(code, (this.rejectedByReason.get(code) ?? 0) + 1);
      throw err;
    }
  }

  private assertRequestShape(req: OfflineOperationRequest): void {
    if (!req.operationId) throw new EdgeEscrowError('REQUEST_INVALID', 'operationId obrigatorio');
    if (!req.tenantId) throw new EdgeEscrowError('REQUEST_INVALID', 'tenantId obrigatorio');
    if (typeof req.occurredAtMs !== 'number' || !Number.isFinite(req.occurredAtMs)) {
      throw new EdgeEscrowError('REQUEST_INVALID', 'occurredAtMs invalido');
    }
    this.assertCents(req.amountCents);
    if (req.amountCents === 0) throw new EdgeEscrowError('REQUEST_INVALID', 'amountCents deve ser maior que zero');
    if (!req.escrowAccount) throw new EdgeEscrowError('REQUEST_INVALID', 'escrowAccount obrigatorio');
    if (!this.balances.has(req.escrowAccount)) {
      throw new EdgeEscrowError('ACCOUNT_UNKNOWN', 'conta escrow nao segregada localmente: ' + req.escrowAccount);
    }
  }

  private assertZeroTrust(req: OfflineOperationRequest, nowMs: number): OfflineRiskDecision {
    const device = this.devices.get(req.deviceFingerprint);
    if (!device) {
      throw new EdgeEscrowError('DEVICE_NOT_HOMOLOGATED', 'device fingerprint nao homologado (Camada 2)');
    }

    const expectedStep = Math.floor(nowMs / TOTP_STEP_MS);
    let totpOk = false;
    let totpStep = Math.floor(req.occurredAtMs / TOTP_STEP_MS);
    for (let step = expectedStep - TOTP_WINDOW_STEPS; step <= expectedStep + TOTP_WINDOW_STEPS; step++) {
      const candidate = totpAt(device.totpSecretHex, step * TOTP_STEP_MS);
      if (this.safeEqual(candidate, req.totpCode)) {
        totpOk = true;
        totpStep = step;
        break;
      }
    }
    if (!totpOk) {
      throw new EdgeEscrowError('TOTP_INVALID', 'token TOTP/HSM offline invalido ou fora da janela curta');
    }

    const driftMs = Math.abs(nowMs - req.occurredAtMs);
    if (driftMs > TOTP_STEP_MS * (TOTP_WINDOW_STEPS + 1)) {
      throw new EdgeEscrowError('TOTP_DRIFT', 'deriva de relogio excede janela TOTP: ' + String(driftMs) + 'ms');
    }

    return {
      approved: true,
      checks: [
        { name: 'device_fingerprint.camada_2', passed: true },
        { name: 'totp_hsm_offline.camada_2', passed: true },
        { name: 'risk_limits.camada_5', passed: true }
      ]
    };
  }

  private assertRiskLimits(req: OfflineOperationRequest, nowMs: number): void {
    if (req.amountCents > this.riskLimits.maxPerOperationCents) {
      throw new EdgeEscrowError(
        'RISK_LIMIT_PER_OP',
        'valor ' + String(req.amountCents) + ' excede teto por operacao ' + String(this.riskLimits.maxPerOperationCents) + ' (Camada 5)'
      );
    }

    this.pruneWindow(req.tenantId, nowMs);
    const windowOps = this.tenantWindowOps.get(req.tenantId) ?? [];
    let windowTotal = 0;
    for (const op of windowOps) windowTotal += op.amountCents;
    if (windowTotal + req.amountCents > this.riskLimits.maxPerWindowCents) {
      throw new EdgeEscrowError(
        'RISK_LIMIT_WINDOW',
        'exposicao em janela ' + String(windowTotal + req.amountCents) + ' excede teto ' + String(this.riskLimits.maxPerWindowCents) + ' (Camada 5)'
      );
    }

    const balance = this.balances.get(req.escrowAccount) as number;
    if (req.amountCents > balance) {
      throw new EdgeEscrowError(
        'SEGREGATED_LIQUIDITY',
        'saldo segregado insuficiente em ' + req.escrowAccount + ': ' + String(balance)
      );
    }
    const ceiling = this.ceilings.get(req.escrowAccount);
    if (ceiling !== undefined) {
      let exposure = 0;
      for (const e of this.ledger) {
        if (e.account === req.escrowAccount && e.direction === 'DEBIT') exposure += e.amountCents;
      }
      if (exposure + req.amountCents > ceiling) {
        throw new EdgeEscrowError(
          'SEGREGATED_LIQUIDITY',
          'exposicao offline ' + String(exposure + req.amountCents) + ' excede teto de liquidez segregada ' + String(ceiling) + ' (Camada 6)'
        );
      }
    }
  }

  private applyOperation(req: OfflineOperationRequest, validatedAtMs: number): SignedReceipt {
    const device = this.devices.get(req.deviceFingerprint) as HomologatedDevice;
    const balanceBefore = this.balances.get(req.escrowAccount) as number;
    this.balances.set(req.escrowAccount, balanceBefore - req.amountCents);
    this.ledger.push({
      atMs: validatedAtMs,
      operationId: req.operationId,
      account: req.escrowAccount,
      direction: 'DEBIT',
      amountCents: req.amountCents,
      memo: req.kind
    });
    const settlementAccount = 'ESCROW:SETTLEMENT:OFFLINE';
    if (!this.balances.has(settlementAccount)) this.balances.set(settlementAccount, 0);
    this.balances.set(settlementAccount, (this.balances.get(settlementAccount) as number) + req.amountCents);
    this.ledger.push({
      atMs: validatedAtMs,
      operationId: req.operationId,
      account: settlementAccount,
      direction: 'CREDIT',
      amountCents: req.amountCents,
      memo: req.kind
    });

    const deviceFingerprintHash = fingerprintHash(req.deviceFingerprint);
    const totpStep = Math.floor(req.occurredAtMs / TOTP_STEP_MS);
    const receiptId = createHash('sha256')
      .update([req.tenantId, req.operationId, String(req.occurredAtMs), String(req.amountCents)].join('|'))
      .digest('hex');
    const unsigned = {
      receiptId,
      operationId: req.operationId,
      kind: req.kind,
      tenantId: req.tenantId,
      amountCents: req.amountCents,
      escrowAccount: req.escrowAccount,
      occurredAtMs: req.occurredAtMs,
      validatedAtMs,
      deviceFingerprintHash,
      totpStep
    };
    const signatureHex = this.signReceipt(device.hsmKeyHex, unsigned);
    return { ...unsigned, signatureHex };
  }

  verifyReceiptSignature(deviceFingerprint: string, receipt: SignedReceipt): boolean {
    const device = this.devices.get(deviceFingerprint);
    if (!device) return false;
    const unsigned = {
      receiptId: receipt.receiptId,
      operationId: receipt.operationId,
      kind: receipt.kind,
      tenantId: receipt.tenantId,
      amountCents: receipt.amountCents,
      escrowAccount: receipt.escrowAccount,
      occurredAtMs: receipt.occurredAtMs,
      validatedAtMs: receipt.validatedAtMs,
      deviceFingerprintHash: receipt.deviceFingerprintHash,
      totpStep: receipt.totpStep
    };
    const expected = this.signReceipt(device.hsmKeyHex, unsigned);
    return this.safeEqual(expected, receipt.signatureHex);
  }

  private signReceipt(
    hsmKeyHex: string,
    receipt: Omit<SignedReceipt, 'signatureHex'>
  ): string {
    const material = [
      receipt.receiptId,
      receipt.operationId,
      receipt.kind,
      receipt.tenantId,
      String(receipt.amountCents),
      receipt.escrowAccount,
      String(receipt.occurredAtMs),
      String(receipt.validatedAtMs),
      receipt.deviceFingerprintHash,
      String(receipt.totpStep)
    ].join('|');
    return createHmac('sha256', Buffer.from(hsmKeyHex, 'hex')).update(material, 'utf8').digest('hex');
  }

  private registerWindowExposure(req: OfflineOperationRequest, nowMs: number): void {
    this.pruneWindow(req.tenantId, nowMs);
    const ops = this.tenantWindowOps.get(req.tenantId) ?? [];
    ops.push({ atMs: nowMs, amountCents: req.amountCents });
    this.tenantWindowOps.set(req.tenantId, ops);
  }

  private pruneWindow(tenantId: string, nowMs: number): void {
    const ops = this.tenantWindowOps.get(tenantId);
    if (!ops) return;
    const kept = ops.filter((op) => nowMs - op.atMs < this.riskLimits.windowMs);
    this.tenantWindowOps.set(tenantId, kept);
  }

  windowExposureCents(tenantId: string, nowMs?: number): number {
    this.pruneWindow(tenantId, nowMs ?? this.clock());
    const ops = this.tenantWindowOps.get(tenantId) ?? [];
    let total = 0;
    for (const op of ops) total += op.amountCents;
    return total;
  }

  private assertCents(v: number): void {
    if (!Number.isInteger(v) || v < 0 || v > Number.MAX_SAFE_INTEGER) {
      throw new EdgeEscrowError('NON_INTEGER_CENTS', 'valor monetario deve ser inteiro nao negativo em centavos: ' + String(v));
    }
  }

  private safeEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
  }

  metricsSnapshot(): EdgeEscrowMetricsSnapshot {
    const accounts: Array<{ account: string; balanceCents: number }> = [];
    for (const [account, balanceCents] of this.balances.entries()) {
      accounts.push({ account, balanceCents });
    }
    const exposure: Record<string, number> = {};
    for (const [tenantId, ops] of this.tenantWindowOps.entries()) {
      let total = 0;
      for (const op of ops) total += op.amountCents;
      exposure[tenantId] = total;
    }
    const rejected: Record<string, number> = {};
    for (const [code, count] of this.rejectedByReason.entries()) rejected[code] = count;
    return {
      operationsProcessed: this.operationsProcessed,
      operationsRejected: this.operationsRejected,
      rejectedByReason: rejected,
      accounts,
      windowExposureByTenant: exposure,
      generatedAtMs: this.clock()
    };
  }

  toPrometheusText(): string {
    const snap = this.metricsSnapshot();
    const lines: string[] = [];
    lines.push('# HELP edge_escrow_operations_processed_total Operacoes processadas offline');
    lines.push('# TYPE edge_escrow_operations_processed_total counter');
    lines.push('edge_escrow_operations_processed_total ' + String(snap.operationsProcessed));
    lines.push('# HELP edge_escrow_operations_rejected_total Operacoes rejeitadas offline por motivo');
    lines.push('# TYPE edge_escrow_operations_rejected_total counter');
    for (const [code, count] of Object.entries(snap.rejectedByReason)) {
      lines.push('edge_escrow_operations_rejected_total{reason="' + code + '"} ' + String(count));
    }
    lines.push('# HELP edge_escrow_balance_cents Saldo local por conta escrow');
    lines.push('# TYPE edge_escrow_balance_cents gauge');
    for (const acc of snap.accounts) {
      lines.push('edge_escrow_balance_cents{account="' + acc.account + '"} ' + String(acc.balanceCents));
    }
    lines.push('# HELP edge_escrow_window_exposure_cents Exposicao offline em janela por tenant');
    lines.push('# TYPE edge_escrow_window_exposure_cents gauge');
    for (const [tenantId, cents] of Object.entries(snap.windowExposureByTenant)) {
      lines.push('edge_escrow_window_exposure_cents{tenant="' + tenantId + '"} ' + String(cents));
    }
    return lines.join('\n') + '\n';
  }
}

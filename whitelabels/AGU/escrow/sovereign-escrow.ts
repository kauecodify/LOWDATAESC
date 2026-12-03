/**
 * CAMADA 6 SOBERANA — Escrow segregado da whitelabel AGU.
 *
 * Razao de custodia segregada (padrao Camada 6 do LOWDATAESC) com trilha
 * WORM encadeada: cada lancamento (debito/credito) e hash-encadeado ao
 * anterior (SHA-256 sobre JSON canonico) e NAO existe API de remocao ou
 * edicao. Invariantes obrigatorios:
 *   E1 - valores em centavos bigint inteiros nao negativos;
 *   E2 - saldo nunca negativo (debito sem saldo -> falha fail-closed);
 *   E3 - conservacao global: sum(creditos) - sum(debitos) == sum(saldos);
 *   E4 - cadeia imutavel: recomputacao cega do headHash deve bater;
 *   E5 - roteamento do Split Payment D-0 deposita exatamente a alocacao
 *        do engine de cruzamento (nenhum centavo criado ou destruido).
 */

import { canonicalJson, hashCanonical } from '../../INMETRO/runtime/audit-chain';
import { YearCrossProjection } from '../engines/debt-fiscal-cross';

export type EscrowPurpose =
  | 'NET_RECEIVER'
  | 'TAX_SPLIT'
  | 'DEBT_AMORTIZATION_ESCROW'
  | 'INFRA_AUDIT_FEE'
  | 'POOL_SETTLEMENT';

export interface EscrowEntry {
  sequence: number;
  timestamp: string;
  account: string;
  purpose: EscrowPurpose;
  debitCents: string;
  creditCents: string;
  memo: string;
  prevHash: string;
  entryHash: string;
}

export class EscrowIntegrityError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super('[AGU_ESCROW] ' + code + ': ' + message);
    this.name = 'EscrowIntegrityError';
    this.code = code;
  }
}

function assertCentsBig(v: bigint, what: string): void {
  if (v < 0n) throw new EscrowIntegrityError('ESCROW_BALANCE', what + ' negativo em centavos');
}

export const escrowAccountOf = (tenantSlug: string, purpose: EscrowPurpose): string =>
  'escrow:' + tenantSlug + ':' + purpose;

const PURPOSE_BY_FIELD: Readonly<Record<string, EscrowPurpose>> = {
  netReceiverCents: 'NET_RECEIVER',
  taxSplitCents: 'TAX_SPLIT',
  debtAmortizationEscrowCents: 'DEBT_AMORTIZATION_ESCROW',
  infraAuditFeeCents: 'INFRA_AUDIT_FEE',
};

export class SovereignEscrowLayer {
  private readonly balances = new Map<string, bigint>();
  private readonly purposes = new Map<string, EscrowPurpose>();
  private readonly entries: EscrowEntry[] = [];

  constructor(private readonly clock: () => string = () => new Date().toISOString()) {}

  get headHash(): string {
    const last = this.entries[this.entries.length - 1];
    return last ? last.entryHash : hashCanonical({ kind: 'AGU_ESCROW_GENESIS' });
  }

  openAccount(account: string, purpose: EscrowPurpose, initialCents: string = '0'): void {
    if (!account) throw new EscrowIntegrityError('ESCROW_BALANCE', 'conta escrow obrigatoria');
    if (this.balances.has(account)) {
      throw new EscrowIntegrityError('ESCROW_BALANCE', 'conta escrow ja aberta: ' + account);
    }
    const initial = BigInt(initialCents);
    assertCentsBig(initial, 'saldo inicial');
    this.balances.set(account, initial);
    this.purposes.set(account, purpose);
    this.append(account, purpose, '0', initial.toString(), 'abertura de conta escrow segregada');
  }

  private requireAccount(account: string): bigint {
    const balance = this.balances.get(account);
    if (balance === undefined) {
      throw new EscrowIntegrityError('ESCROW_BALANCE', 'conta escrow inexistente: ' + account);
    }
    return balance;
  }

  balanceOf(account: string): string {
    return this.requireAccount(account).toString();
  }

  purposeOf(account: string): EscrowPurpose {
    this.requireAccount(account);
    return this.purposes.get(account) as EscrowPurpose;
  }

  credit(account: string, cents: string, memo: string): string {
    const amount = BigInt(cents);
    if (amount <= 0n) throw new EscrowIntegrityError('ESCROW_BALANCE', 'credito deve ser positivo em centavos');
    const balance = this.requireAccount(account);
    this.balances.set(account, balance + amount);
    this.append(account, this.purposes.get(account) as EscrowPurpose, '0', amount.toString(), memo);
    return this.balanceOf(account);
  }

  debit(account: string, cents: string, memo: string): string {
    const amount = BigInt(cents);
    if (amount <= 0n) throw new EscrowIntegrityError('ESCROW_BALANCE', 'debito deve ser positivo em centavos');
    const balance = this.requireAccount(account);
    if (balance < amount) {
      throw new EscrowIntegrityError(
        'ESCROW_BALANCE',
        'saldo insuficiente em ' + account + ': ' + balance.toString() + ' < ' + amount.toString(),
      );
    }
    this.balances.set(account, balance - amount);
    this.append(account, this.purposes.get(account) as EscrowPurpose, amount.toString(), '0', memo);
    return this.balanceOf(account);
  }

  /**
   * E5: roteia a alocacao anual do engine de cruzamento para as contas
   * escrow segregadas do tenant, sem friccao e sem criacao de centavos.
   */
  routeYearAllocation(tenantSlug: string, projection: YearCrossProjection): readonly { account: string; cents: string }[] {
    const routed: { account: string; cents: string }[] = [];
    for (const [field, purpose] of Object.entries(PURPOSE_BY_FIELD)) {
      const cents = (projection as unknown as Record<string, string>)[field];
      if (!cents || BigInt(cents) === 0n) continue;
      const account = escrowAccountOf(tenantSlug, purpose);
      if (!this.balances.has(account)) this.openAccount(account, purpose);
      this.credit(account, cents, 'split D-0 ' + projection.year + ' (' + projection.phase + ')');
      routed.push({ account, cents });
    }
    return routed;
  }

  private append(account: string, purpose: EscrowPurpose, debitCents: string, creditCents: string, memo: string): EscrowEntry {
    const prevHash = this.headHash;
    const timestamp = this.clock();
    const sequence = this.entries.length + 1;
    const entryHash = hashCanonical({
      sequence, timestamp, account, purpose, debitCents, creditCents, memo, prevHash,
    });
    const entry: EscrowEntry = {
      sequence, timestamp, account, purpose, debitCents, creditCents, memo, prevHash, entryHash,
    };
    this.entries.push(entry);
    return entry;
  }

  /**
   * E3 + E4: conservacao global e recomputacao cega da cadeia.
   */
  verify(): { valid: boolean; length: number; headHash: string; conservationExact: boolean } {
    let credits = 0n;
    let debits = 0n;
    for (const balance of this.balances.values()) {
      if (balance < 0n) return { valid: false, length: this.entries.length, headHash: this.headHash, conservationExact: false };
    }
    let prevHash = hashCanonical({ kind: 'AGU_ESCROW_GENESIS' });
    for (const entry of this.entries) {
      const recomputed = hashCanonical({
        sequence: entry.sequence, timestamp: entry.timestamp, account: entry.account,
        purpose: entry.purpose, debitCents: entry.debitCents, creditCents: entry.creditCents,
        memo: entry.memo, prevHash,
      });
      if (recomputed !== entry.entryHash || entry.prevHash !== prevHash) {
        return { valid: false, length: this.entries.length, headHash: this.headHash, conservationExact: false };
      }
      prevHash = entry.entryHash;
      credits += BigInt(entry.creditCents);
      debits += BigInt(entry.debitCents);
    }
    let totalBalances = 0n;
    for (const balance of this.balances.values()) totalBalances += balance;
    const conservationExact = credits - debits === totalBalances;
    return { valid: prevHash === this.headHash, length: this.entries.length, headHash: this.headHash, conservationExact };
  }

  proofOfReserves(): string {
    const snapshot: Record<string, string> = {};
    const accounts = [...this.balances.keys()].sort();
    for (const account of accounts) {
      const balance = this.balances.get(account);
      if (balance === undefined) continue;
      snapshot[account] = balance.toString();
    }
    return hashCanonical({ kind: 'AGU_ESCROW_PROOF_OF_RESERVES', balances: snapshot, headHash: this.headHash });
  }
}

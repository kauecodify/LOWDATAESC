import { TOTAL_BPS } from './money';
import type { CarteiraTipo, DeputadoSplit, SplitConfig } from './types';

export const ESCROW_MIN_BP = 50;
export const SECOND_SIGNATURE_THRESHOLD_BP = 500;
export const PENDING_APPROVAL_TIMEOUT_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_POLICY: Array<{ tipo: CarteiraTipo; bp: number; minBp: number }> = [
  { tipo: 'LIQUIDA', bp: 7500, minBp: 0 },
  { tipo: 'RETENCAO', bp: 1700, minBp: 500 },
  { tipo: 'ESCROW', bp: 750, minBp: ESCROW_MIN_BP },
  { tipo: 'TAXA', bp: 50, minBp: 0 }
];

export class GuardrailError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super('[' + code + '] ' + message);
    this.name = 'GuardrailError';
    this.code = code;
  }
}

/**
 * Carteiras default proporcionais ao percentual do deputado, garantindo
 * soma(carteiras) = percentualBp e ESCROW >= ESCROW_MIN_BP.
 */
export function defaultCarteiras(percentualBp: number): Array<{ tipo: CarteiraTipo; carteiraId: null; percentualBp: number; minBp: number }> {
  if (!Number.isInteger(percentualBp) || percentualBp < 0 || percentualBp > TOTAL_BPS) {
    throw new GuardrailError('BP_INVALIDO', 'percentualBp deve estar entre 0 e 10000');
  }
  const escrow = Math.min(percentualBp, Math.max(ESCROW_MIN_BP, Math.round(percentualBp * 0.075)));
  const taxa = Math.min(Math.round(percentualBp * 0.005), Math.max(0, percentualBp - escrow));
  const retencaoMax = Math.max(0, percentualBp - escrow - taxa);
  const retencao = Math.min(retencaoMax, Math.max(0, Math.round(percentualBp * 0.17)));
  const liquida = percentualBp - escrow - taxa - retencao;
  return [
    { tipo: 'LIQUIDA', carteiraId: null, percentualBp: liquida, minBp: 0 },
    { tipo: 'RETENCAO', carteiraId: null, percentualBp: retencao, minBp: Math.min(retencao, Math.max(1, Math.round(percentualBp * 0.05))) },
    { tipo: 'ESCROW', carteiraId: null, percentualBp: escrow, minBp: ESCROW_MIN_BP },
    { tipo: 'TAXA', carteiraId: null, percentualBp: taxa, minBp: 0 }
  ];
}

export function totalBp(deputados: DeputadoSplit[]): number {
  return deputados.reduce((s, d) => s + d.percentualBp, 0);
}

export function validateConfig(deputados: DeputadoSplit[]): void {
  const sum = totalBp(deputados);
  if (Math.abs(sum - TOTAL_BPS) > 0) {
    throw new GuardrailError('SOMA_INVALIDA', 'soma dos percentuais ' + sum + ' bp difere de ' + TOTAL_BPS + ' bp');
  }
  for (const dep of deputados) {
    const cw = dep.carteiras.reduce((s, c) => s + c.percentualBp, 0);
    if (cw !== dep.percentualBp) {
      throw new GuardrailError('CARTEIRA_INVALIDA', 'soma das carteiras do deputado ' + dep.deputadoId + ' (' + cw + ' bp) difere do percentual dele (' + dep.percentualBp + ' bp)');
    }
    const escrow = dep.carteiras.find((c) => c.tipo === 'ESCROW');
    if (!escrow || escrow.percentualBp < ESCROW_MIN_BP) {
      throw new GuardrailError('ESCROW_MINIMO', 'ESCROW e obrigatorio com no minimo ' + ESCROW_MIN_BP + ' bp por deputado');
    }
    const retencao = dep.carteiras.find((c) => c.tipo === 'RETENCAO');
    if (retencao && retencao.percentualBp < retencao.minBp) {
      throw new GuardrailError('RETENCAO_MINIMA', 'RETENCAO abaixo do minimo legal de ' + retencao.minBp + ' bp');
    }
  }
}

/** ±5 p.p. em relacao a versao publicada exige segunda assinatura. */
export function needsSecondSignature(draft: SplitConfig, published: SplitConfig | null): boolean {
  if (!published) return false;
  return draft.deputados.some((d) => {
    const pub = published.deputados.find((p) => p.deputadoId === d.deputadoId);
    if (!pub) return d.percentualBp > 0;
    return Math.abs(d.percentualBp - pub.percentualBp) > SECOND_SIGNATURE_THRESHOLD_BP;
  });
}

export interface DiffChange {
  deputadoId: string;
  field: string;
  from: string;
  to: string;
  deltaBp: number;
  kind: 'added' | 'removed' | 'changed';
}

export function diffConfigs(from: SplitConfig | null, to: SplitConfig): DiffChange[] {
  const changes: DiffChange[] = [];
  const fromMap = new Map((from?.deputados ?? []).map((d) => [d.deputadoId, d]));
  const toIds = new Set(to.deputados.map((d) => d.deputadoId));
  for (const d of to.deputados) {
    const prev = fromMap.get(d.deputadoId);
    if (!prev) {
      if (d.percentualBp > 0) {
        changes.push({ deputadoId: d.deputadoId, field: 'percentualBp', from: '0', to: String(d.percentualBp), deltaBp: d.percentualBp, kind: 'added' });
      }
      continue;
    }
    if (prev.percentualBp !== d.percentualBp) {
      changes.push({ deputadoId: d.deputadoId, field: 'percentualBp', from: String(prev.percentualBp), to: String(d.percentualBp), deltaBp: d.percentualBp - prev.percentualBp, kind: 'changed' });
    }
  }
  for (const prev of from?.deputados ?? []) {
    if (!toIds.has(prev.deputadoId) && prev.percentualBp > 0) {
      changes.push({ deputadoId: prev.deputadoId, field: 'percentualBp', from: String(prev.percentualBp), to: '0', deltaBp: -prev.percentualBp, kind: 'removed' });
    }
  }
  return changes;
}

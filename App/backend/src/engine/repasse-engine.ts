import { randomUUID } from 'node:crypto';
import { chainHash } from '../domain/hash';
import { allocateByBp, TOTAL_BPS } from '../domain/money';
import type { Deputado, LedgerEvent, SplitConfig } from '../domain/types';

export interface ExecuteRequest {
  valorTotalCents: number;
  deputadosIds: string[];
  splitMode: 'equal' | 'percentual' | 'custom';
  customWeightsBp?: Record<string, number>;
}

export interface AllocationResult {
  deputadoId: string;
  brutoCents: number;
  liquidoCents: number;
  retencaoCents: number;
  escrowCents: number;
  taxCents: number;
  hash: string;
}

export interface ExecuteResult {
  txId: string;
  hash: string;
  allocations: AllocationResult[];
  events: Omit<LedgerEvent, 'id'>[];
  balancesAfter: Map<string, number>;
}

export interface RepasseEngineDeps {
  getPublishedConfig(): SplitConfig | null;
  listDeputados(): Deputado[];
}

/**
 * Executa o repasse com split default 75/17/7.5/0.5 (percentual published),
 * alocacao por maior resto entre deputados e hash SHA-256 por perna.
 */
export function executeSplit(req: ExecuteRequest, deps: RepasseEngineDeps): ExecuteResult {
  if (!Number.isInteger(req.valorTotalCents) || req.valorTotalCents <= 0) {
    throw new Error('[SPLIT_INVALID] valorTotalCents deve ser inteiro positivo');
  }
  if (!Array.isArray(req.deputadosIds) || req.deputadosIds.length === 0) {
    throw new Error('[SPLIT_INVALID] deputadosIds deve conter ao menos um deputado');
  }

  const config = deps.getPublishedConfig();
  const deputados = deps.listDeputados();
  const byId = new Map(deputados.map((d) => [d.id, d]));
  for (const id of req.deputadosIds) {
    if (!byId.has(id)) {
      throw new Error('[SPLIT_INVALID] deputado desconhecido: ' + id);
    }
  }

  let weights: Array<{ id: string; bp: number }>;
  if (req.splitMode === 'equal') {
    const bp = Math.floor(TOTAL_BPS / req.deputadosIds.length);
    weights = req.deputadosIds.map((id) => ({ id, bp }));
  } else if (req.splitMode === 'custom') {
    weights = req.deputadosIds.map((id) => ({ id, bp: req.customWeightsBp?.[id] ?? 0 }));
  } else {
    weights = req.deputadosIds.map((id) => {
      const entry = config?.deputados.find((d) => d.deputadoId === id);
      return { id, bp: entry ? entry.percentualBp : 0 };
    });
  }
  const sumBp = weights.reduce((s, w) => s + w.bp, 0);
  if (sumBp <= 0) {
    throw new Error('[SPLIT_INVALID] soma de pesos resultante e zero');
  }

  const liquidaBp = 7500;
  const retencaoBp = 1700;
  const escrowBp = 750;
  const taxaBp = 50;

  const grossAlloc = allocateByBp(req.valorTotalCents, weights);
  const txId = randomUUID();
  let prevLegHash = '0'.repeat(64);
  const allocations: AllocationResult[] = [];
  const events: Omit<LedgerEvent, 'id'>[] = [];
  const balancesAfter = new Map<string, number>();
  const now = new Date().toISOString();

  for (const alloc of grossAlloc) {
    if (alloc.cents === 0) continue;
    const perna = allocateByBp(alloc.cents, [
      { id: 'liquido', bp: liquidaBp },
      { id: 'retencao', bp: retencaoBp },
      { id: 'escrow', bp: escrowBp },
      { id: 'taxa', bp: taxaBp }
    ]);
    const get = (k: string) => perna.find((p) => p.id === k)!.cents;
    const liquido = get('liquido');
    const retencao = get('retencao');
    const escrow = get('escrow');
    const taxa = get('taxa');
    const legHash = chainHash(prevLegHash, {
      txId,
      deputadoId: alloc.id,
      brutoCents: alloc.cents,
      liquidoCents: liquido,
      retencaoCents: retencao,
      escrowCents: escrow,
      taxCents: taxa
    });
    prevLegHash = legHash;
    allocations.push({
      deputadoId: alloc.id,
      brutoCents: alloc.cents,
      liquidoCents: liquido,
      retencaoCents: retencao,
      escrowCents: escrow,
      taxCents: taxa,
      hash: legHash
    });
    events.push({
      txId,
      deputadoId: alloc.id,
      deputadoNome: byId.get(alloc.id)?.nome ?? alloc.id,
      brutoCents: alloc.cents,
      liquidoCents: liquido,
      retencaoCents: retencao,
      escrowCents: escrow,
      taxCents: taxa,
      hash: legHash,
      status: 'pending',
      createdAt: now
    });
    balancesAfter.set(alloc.id, (byId.get(alloc.id)?.saldoCents ?? 0) + liquido);
  }

  const txHash = chainHash('0'.repeat(64), { txId, legs: allocations.map((a) => a.hash) });
  return { txId, hash: txHash, allocations, events, balancesAfter };
}

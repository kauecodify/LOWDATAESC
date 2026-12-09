import type { LedgerEvent } from '../types/api';

export interface SplitExecutedPayload {
  txId: string;
  allocations: Allocation[];
  hash: string;
}

export interface Allocation {
  deputadoId: string;
  brutoCents: number;
  liquidoCents: number;
  retencaoCents: number;
  escrowCents: number;
  taxCents: number;
  hash: string;
}

export interface WsEventMap {
  split_executed: SplitExecutedPayload;
  balance_updated: { deputadoId: string; saldoCents: number; deltaCents: number };
  audit_failed: { txId: string; deputadoId: string; expectedHash: string; actualHash: string };
  split_config_updated: { configId: string; version: string; hash: string };
  config_approval_requested: { configId: string; version: string; requestedBy: string };
  read_only_entered: { reason: 'split_in_flight'; pendingTxIds: string[] };
  read_only_exited: Record<string, never>;
  connection_state: { state: 'online' | 'offline' | 'reconnecting' };
}

export type WsEvent = { [K in keyof WsEventMap]: { type: K; payload: WsEventMap[K] } }[keyof WsEventMap];

type Handler = (e: WsEvent) => void;

const listeners = new Set<Handler>();

export function emitWsEvent(e: WsEvent): void {
  listeners.forEach((h) => h(e));
}

export function onWsEvent(handler: Handler): () => void {
  listeners.add(handler);
  return () => {
    listeners.delete(handler);
  };
}

export function ledgerFromAllocation(alloc: Allocation, txId: string, nome: string): LedgerEvent {
  return {
    id: Date.now(),
    txId,
    deputadoId: alloc.deputadoId,
    deputadoNome: nome,
    brutoCents: alloc.brutoCents,
    liquidoCents: alloc.liquidoCents,
    retencaoCents: alloc.retencaoCents,
    escrowCents: alloc.escrowCents,
    taxCents: alloc.taxCents,
    hash: alloc.hash,
    status: 'pending',
    createdAt: new Date().toISOString()
  };
}

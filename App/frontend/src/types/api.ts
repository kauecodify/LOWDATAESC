export type ConfigStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'PUBLISHED' | 'REJECTED';

export type CarteiraTipo = 'LIQUIDA' | 'RETENCAO' | 'ESCROW' | 'FUNDO_PARTIDARIO' | 'TAXA' | 'CUSTOM';

export interface CarteiraSplit {
  tipo: CarteiraTipo;
  carteiraId: string | null;
  percentualBp: number;
  minBp: number;
}

export interface DeputadoSplit {
  deputadoId: string;
  percentualBp: number;
  carteiras: CarteiraSplit[];
}

export interface SplitConfig {
  id: string;
  version: string;
  status: ConfigStatus;
  createdBy: string;
  approvedBy: string | null;
  createdAt: string;
  publishedAt: string | null;
  previousHash: string | null;
  hash: string;
  signature: string | null;
  submittedAt: string | null;
  deputados: DeputadoSplit[];
  selfEditedBp: boolean;
}

export interface Deputado {
  id: string;
  nome: string;
  partido: string;
  uf: string;
  saldoCents: number;
  auditStatus: 'ok' | 'pending' | 'fail';
  ultimoRepasse: { valorCents: number; at: string } | null;
}

export interface LedgerEvent {
  id: number;
  txId: string;
  deputadoId: string;
  deputadoNome: string;
  brutoCents: number;
  liquidoCents: number;
  retencaoCents: number;
  escrowCents: number;
  taxCents: number;
  hash: string;
  status: 'pending' | 'ok' | 'fail';
  createdAt: string;
}

export type AuditAction = 'CREATE_DRAFT' | 'EDIT' | 'SUBMIT' | 'APPROVE' | 'PUBLISH' | 'REJECT' | 'DENY';

export interface AuditEntry {
  id: number;
  configId: string | null;
  actorId: string;
  action: AuditAction;
  field: string | null;
  fromValue: string | null;
  toValue: string | null;
  at: string;
  hash: string;
  prevHash: string | null;
}

export interface DiffChange {
  deputadoId: string;
  field: string;
  from: string;
  to: string;
  deltaBp: number;
  kind: 'added' | 'removed' | 'changed';
}

export interface DiffResponse {
  fromVersion: string;
  toVersion: string;
  changes: DiffChange[];
}

export interface SimulateResponse {
  valorTotalCents: number;
  porDeputado: Array<{ deputadoId: string; valorCents: number; deltaCents: number }>;
  porCarteira: Array<{ deputadoId: string; carteiraTipo: string; valorCents: number }>;
}

export interface SplitExecuteRequest {
  valorTotalCents: number;
  deputadosIds: string[];
  splitMode?: 'equal' | 'percentual' | 'custom';
  customWeightsBp?: Record<string, number>;
}

export interface SplitExecuteResponse {
  txId: string;
  hash: string;
  allocations: Array<{
    deputadoId: string;
    brutoCents: number;
    liquidoCents: number;
    retencaoCents: number;
    escrowCents: number;
    taxCents: number;
    hash: string;
  }>;
}

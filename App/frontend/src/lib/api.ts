import type {
  AuditEntry,
  Deputado,
  DiffResponse,
  LedgerEvent,
  SimulateResponse,
  SplitConfig,
  SplitExecuteRequest,
  SplitExecuteResponse
} from '../types/api';

const BASE = '/v2';

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-actor-id': 'presidente-001', ...(init?.headers ?? {}) }
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = body as { error?: string; message?: string } | null;
    throw new ApiError(res.status, err?.error ?? 'ERROR', err?.message ?? res.statusText);
  }
  return body as T;
}

export const api = {
  deputados: () => request<Deputado[]>('/deputados'),
  splitExecute: (req: SplitExecuteRequest) =>
    request<SplitExecuteResponse>('/split/execute', { method: 'POST', body: JSON.stringify(req) }),
  ledger: (limit = 50) => request<LedgerEvent[]>(`/ledger?limit=${limit}`),

  currentConfig: () => request<SplitConfig | null>('/admin/split-config/current'),
  createDraft: () => request<SplitConfig>('/admin/split-config/draft', { method: 'POST', body: '{}' }),
  patchDraft: (configId: string, body: Record<string, unknown>) =>
    request<SplitConfig>(`/admin/split-config/draft/${configId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  submitDraft: (configId: string) =>
    request<SplitConfig>(`/admin/split-config/${configId}/submit`, { method: 'POST', body: '{}' }),
  approveDraft: (configId: string) =>
    request<SplitConfig>(`/admin/split-config/${configId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ approverId: 'comite-001', signature: 'comite' })
    }),
  publishConfig: (configId: string, totp: string) =>
    request<SplitConfig>(`/admin/split-config/${configId}/publish`, {
      method: 'POST',
      body: JSON.stringify({ totp })
    }),
  simulate: (configId: string, valorTotalCents: number) =>
    request<SimulateResponse>(`/admin/split-config/${configId}/simulate`, {
      method: 'POST',
      body: JSON.stringify({ valorTotalCents })
    }),
  diff: (configId: string) => request<DiffResponse>(`/admin/split-config/${configId}/diff`),
  audit: (configId?: string) =>
    request<AuditEntry[]>(`/admin/split-audit${configId ? `?configId=${configId}` : ''}`)
};

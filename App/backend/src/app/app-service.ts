import { randomUUID } from 'node:crypto';
import { chainHash } from '../domain/hash';
import { allocateByBp } from '../domain/money';
import {
  ESCROW_MIN_BP,
  GuardrailError,
  PENDING_APPROVAL_TIMEOUT_MS,
  defaultCarteiras,
  diffConfigs,
  needsSecondSignature,
  validateConfig
} from '../domain/policy';
import type { AuditEntry, CarteiraTipo, Deputado, LedgerEvent, SplitConfig } from '../domain/types';
import { executeSplit, type ExecuteRequest, type ExecuteResult } from '../engine/repasse-engine';
import type { Store } from '../store/store';

export interface WsEmitter {
  broadcast(event: unknown, channels: string[]): void;
}

export interface PatchDraftBody {
  deputadoId: string;
  percentualBp?: number;
  carteiraTipo?: CarteiraTipo;
  carteiraPercentualBp?: number;
}

export interface ServiceOptions {
  store: Store;
  ws: WsEmitter;
  totpSecret: string;
  adminToken: string | null;
  presidentActorId: string;
  auditVerifyDelayMs?: number;
}

export class AppService {
  readonly store: Store;
  private ws: WsEmitter;
  private totpSecret: string;
  private adminToken: string | null;
  private presidentActorId: string;
  private auditVerifyDelayMs: number;
  private activeTxIds = new Set<string>();
  private timeoutJob: ReturnType<typeof setInterval> | null = null;

  constructor(opts: ServiceOptions) {
    this.store = opts.store;
    this.ws = opts.ws;
    this.totpSecret = opts.totpSecret;
    this.adminToken = opts.adminToken;
    this.presidentActorId = opts.presidentActorId;
    this.auditVerifyDelayMs = opts.auditVerifyDelayMs ?? 400;
  }

  get readOnly(): boolean {
    return this.activeTxIds.size > 0;
  }

  get pendingTxIds(): string[] {
    return [...this.activeTxIds];
  }

  startTimeoutJob(intervalMs = 60000): void {
    if (this.timeoutJob) return;
    this.timeoutJob = setInterval(() => {
      void this.enforceApprovalTimeout();
    }, intervalMs);
    if (typeof this.timeoutJob.unref === 'function') this.timeoutJob.unref();
  }

  stopTimeoutJob(): void {
    if (this.timeoutJob) clearInterval(this.timeoutJob);
    this.timeoutJob = null;
  }

  async enforceApprovalTimeout(now = Date.now()): Promise<number> {
    const configs = await this.store.listConfigs();
    let rejected = 0;
    for (const c of configs) {
      if (c.status !== 'PENDING_APPROVAL' || !c.submittedAt) continue;
      if (now - new Date(c.submittedAt).getTime() >= PENDING_APPROVAL_TIMEOUT_MS) {
        c.status = 'REJECTED';
        await this.store.saveConfig(c);
        await this.audit(c.id, 'system-timeout', 'REJECT', 'status', 'PENDING_APPROVAL', 'REJECTED');
        this.ws.broadcast({ type: 'split_config_updated', payload: { configId: c.id, version: c.version, hash: c.hash } }, ['admin']);
        rejected += 1;
      }
    }
    return rejected;
  }

  async audit(configId: string | null, actorId: string, action: AuditEntry['action'], field?: string | null, fromValue?: string | null, toValue?: string | null): Promise<AuditEntry> {
    const existing = await this.store.listAudit();
    const prevHash = existing.length > 0 ? existing[0].hash : '0'.repeat(64);
    const entry: Omit<AuditEntry, 'id'> = {
      configId,
      actorId,
      action,
      field: field ?? null,
      fromValue: fromValue ?? null,
      toValue: toValue ?? null,
      at: new Date().toISOString(),
      hash: '',
      prevHash
    };
    entry.hash = chainHash(prevHash, { configId, actorId, action, field: entry.field, fromValue: entry.fromValue, toValue: entry.toValue, at: entry.at });
    await this.store.appendAudit(entry);
    return { ...entry, id: -1 };
  }

  private async publishedConfig(): Promise<SplitConfig | null> {
    const configs = await this.store.listConfigs();
    const published = configs.filter((c) => c.status === 'PUBLISHED').sort((a, b) => (a.publishedAt! < b.publishedAt! ? 1 : -1));
    return published[0] ?? null;
  }

  private broadcastReadOnly(): void {
    if (this.readOnly) {
      this.ws.broadcast({ type: 'read_only_entered', payload: { reason: 'split_in_flight', pendingTxIds: this.pendingTxIds } }, ['public', 'admin']);
    } else {
      this.ws.broadcast({ type: 'read_only_exited', payload: {} }, ['public', 'admin']);
    }
  }

  async listDeputados(): Promise<Deputado[]> {
    return this.store.listDeputados();
  }

  async listLedger(limit: number): Promise<LedgerEvent[]> {
    return this.store.listLedger(Math.min(Math.max(limit, 1), 200));
  }

  async listAudit(configId?: string): Promise<AuditEntry[]> {
    return this.store.listAudit(configId);
  }

  async getConfig(configId: string): Promise<SplitConfig | null> {
    const configs = await this.store.listConfigs();
    return configs.find((c) => c.id === configId) ?? null;
  }

  async currentConfig(): Promise<SplitConfig | null> {
    return this.publishedConfig();
  }

  async createDraft(actorId: string): Promise<SplitConfig> {
    const published = await this.publishedConfig();
    const base: SplitConfig = published ?? {
      id: randomUUID(),
      version: 'v1',
      status: 'DRAFT',
      createdBy: actorId,
      approvedBy: null,
      createdAt: new Date().toISOString(),
      publishedAt: null,
      previousHash: null,
      hash: '',
      signature: null,
      submittedAt: null,
      selfEditedBp: false,
      deputados: []
    };
    const deputados = await this.store.listDeputados();
    const draft: SplitConfig = {
      ...base,
      id: randomUUID(),
      version: 'draft-' + Date.now().toString(36) + '-' + randomUUID().slice(0, 8),
      status: 'DRAFT',
      createdBy: actorId,
      approvedBy: null,
      createdAt: new Date().toISOString(),
      publishedAt: null,
      previousHash: published?.hash ?? null,
      hash: '',
      signature: null,
      submittedAt: null,
      selfEditedBp: false,
      deputados: deputados.map((d) => {
        const prev = published?.deputados.find((p) => p.deputadoId === d.id);
        const bp = prev ? prev.percentualBp : Math.floor(10000 / deputados.length);
        return { deputadoId: d.id, percentualBp: bp, carteiras: defaultCarteiras(bp) };
      })
    };
    if (!published) {
      const even = Math.floor(10000 / draft.deputados.length);
      draft.deputados.forEach((d, i) => {
        d.percentualBp = i === 0 ? 10000 - even * (draft.deputados.length - 1) : even;
      });
    }
    draft.hash = chainHash('0'.repeat(64), { version: draft.version, deputados: draft.deputados });
    await this.store.saveConfig(draft);
    await this.audit(draft.id, actorId, 'CREATE_DRAFT', 'version', null, draft.version);
    return draft;
  }

  async patchDraft(configId: string, actorId: string, body: PatchDraftBody): Promise<SplitConfig> {
    if (this.readOnly) {
      await this.audit(configId, actorId, 'DENY', 'edit', null, 'READ_ONLY');
      throw new GuardrailError('READ_ONLY', 'painel bloqueado durante repasse pendente/processando');
    }
    const configs = await this.store.listConfigs();
    const draft = configs.find((c) => c.id === configId);
    if (!draft) throw new GuardrailError('NOT_FOUND', 'config nao encontrada');
    if (draft.status !== 'DRAFT') {
      await this.audit(configId, actorId, 'DENY', 'edit', draft.status, 'DRAFT exigido');
      throw new GuardrailError('STATUS_INVALID', 'somente rascunhos podem ser editados');
    }

    const dep = draft.deputados.find((d) => d.deputadoId === body.deputadoId);
    if (!dep) throw new GuardrailError('NOT_FOUND', 'deputado nao presente na config');

    if (body.carteiraTipo) {
      const carteira = dep.carteiras.find((c) => c.tipo === body.carteiraTipo);
      const novoBp = body.carteiraPercentualBp ?? 0;
      if (body.carteiraTipo === 'ESCROW' && (novoBp < ESCROW_MIN_BP || novoBp === 0)) {
        await this.audit(configId, actorId, 'DENY', `carteira.${body.carteiraTipo}.${body.deputadoId}`, carteira ? String(carteira.percentualBp) : null, String(novoBp));
        throw new GuardrailError('ESCROW_MINIMO', 'ESCROW nao pode ser removido nem ficar abaixo de ' + ESCROW_MIN_BP + ' bp');
      }
      const retencaoMin = Math.min(carteira?.minBp ?? Math.round(dep.percentualBp * 0.05), Math.round(dep.percentualBp * 0.05));
      if (body.carteiraTipo === 'RETENCAO' && novoBp < retencaoMin) {
        await this.audit(configId, actorId, 'DENY', `carteira.${body.carteiraTipo}.${body.deputadoId}`, carteira ? String(carteira.percentualBp) : null, String(novoBp));
        throw new GuardrailError('RETENCAO_MINIMA', 'RETENCAO abaixo do minimo legal de ' + retencaoMin + ' bp');
      }
      if (!carteira) {
        dep.carteiras.push({ tipo: body.carteiraTipo, carteiraId: null, percentualBp: novoBp, minBp: body.carteiraTipo === 'RETENCAO' ? retencaoMin : body.carteiraTipo === 'ESCROW' ? ESCROW_MIN_BP : 0 });
      } else {
        const from = carteira.percentualBp;
        carteira.percentualBp = novoBp;
        if (body.carteiraTipo === 'RETENCAO') {
          carteira.minBp = retencaoMin;
        }
        await this.audit(configId, actorId, 'EDIT', `carteira.${body.carteiraTipo}.${body.deputadoId}`, String(from), String(novoBp));
      }
    } else if (body.percentualBp !== undefined) {
      if (!Number.isInteger(body.percentualBp) || body.percentualBp < 0 || body.percentualBp > 10000) {
        await this.audit(configId, actorId, 'DENY', `percentual.${body.deputadoId}`, String(dep.percentualBp), String(body.percentualBp));
        throw new GuardrailError('BP_INVALIDO', 'percentualBp deve estar entre 0 e 10000');
      }
      const from = dep.percentualBp;
      dep.percentualBp = body.percentualBp;
      if (actorId === this.presidentActorId && from !== body.percentualBp) {
        draft.selfEditedBp = true;
      }
      await this.audit(configId, actorId, 'EDIT', `percentual.${body.deputadoId}`, String(from), String(body.percentualBp));
    }

    draft.hash = chainHash('0'.repeat(64), { version: draft.version, deputados: draft.deputados });
    await this.store.saveConfig(draft);
    return draft;
  }

  async submitDraft(configId: string, actorId: string): Promise<SplitConfig> {
    const configs = await this.store.listConfigs();
    const draft = configs.find((c) => c.id === configId);
    if (!draft) throw new GuardrailError('NOT_FOUND', 'config nao encontrada');
    if (draft.status !== 'DRAFT') throw new GuardrailError('STATUS_INVALID', 'somente DRAFT pode ser submetido');
    validateConfig(draft.deputados);
    draft.status = 'PENDING_APPROVAL';
    draft.submittedAt = new Date().toISOString();
    await this.store.saveConfig(draft);
    await this.audit(configId, actorId, 'SUBMIT', 'status', 'DRAFT', 'PENDING_APPROVAL');
    this.ws.broadcast({ type: 'config_approval_requested', payload: { configId, version: draft.version, requestedBy: actorId } }, ['admin']);
    return draft;
  }

  async approveDraft(configId: string, approverId: string): Promise<SplitConfig> {
    const configs = await this.store.listConfigs();
    const draft = configs.find((c) => c.id === configId);
    if (!draft) throw new GuardrailError('NOT_FOUND', 'config nao encontrada');
    if (draft.status !== 'PENDING_APPROVAL') throw new GuardrailError('STATUS_INVALID', 'config nao esta PENDING_APPROVAL');
    if (approverId === draft.createdBy) {
      await this.audit(configId, approverId, 'DENY', 'approve', null, 'mesmo autor');
      throw new GuardrailError('APPROVER_INVALID', 'segunda assinatura deve ser de usuario distinto do autor');
    }
    draft.approvedBy = approverId;
    await this.store.saveConfig(draft);
    await this.audit(configId, approverId, 'APPROVE', 'approvedBy', null, approverId);
    return draft;
  }

  async publishConfig(configId: string, actorId: string, totp: string): Promise<SplitConfig> {
    const configs = await this.store.listConfigs();
    const draft = configs.find((c) => c.id === configId);
    if (!draft) throw new GuardrailError('NOT_FOUND', 'config nao encontrada');
    if (draft.status !== 'PENDING_APPROVAL') {
      await this.audit(configId, actorId, 'DENY', 'publish', draft.status, 'PENDING_APPROVAL exigido');
      throw new GuardrailError('STATUS_INVALID', 'somente PENDING_APPROVAL pode ser publicado');
    }
    const secret = process.env.TOTP_SECRET || this.totpSecret;
    const { verifyTotp } = await import('../domain/totp');
    if (!verifyTotp(totp, secret)) {
      await this.audit(configId, actorId, 'DENY', 'publish', null, 'TOTP invalido');
      throw new GuardrailError('TOTP_INVALIDO', 'codigo 2FA invalido');
    }
    const published = await this.publishedConfig();
    const secondSigNeeded = needsSecondSignature(draft, published) || draft.selfEditedBp;
    if (secondSigNeeded && (!draft.approvedBy || draft.approvedBy === draft.createdBy)) {
      await this.audit(configId, actorId, 'DENY', 'publish', null, 'segunda assinatura ausente');
      throw new GuardrailError('SEGUNDA_ASSINATURA', 'publicacao exige segunda assinatura (±5 p.p. ou auto-edicao)');
    }
    validateConfig(draft.deputados);
    draft.status = 'PUBLISHED';
    draft.publishedAt = new Date().toISOString();
    draft.previousHash = published?.hash ?? null;
    draft.signature = 'totp-verified';
    draft.hash = chainHash(draft.previousHash ?? '0'.repeat(64), { version: draft.version, deputados: draft.deputados, previousHash: draft.previousHash });
    await this.store.saveConfig(draft);
    await this.audit(configId, actorId, 'PUBLISH', 'status', 'PENDING_APPROVAL', 'PUBLISHED');
    this.ws.broadcast({ type: 'split_config_updated', payload: { configId, version: draft.version, hash: draft.hash } }, ['public', 'admin']);
    return draft;
  }

  async diffConfig(configId: string): Promise<{ fromVersion: string; toVersion: string; changes: ReturnType<typeof diffConfigs> }> {
    const configs = await this.store.listConfigs();
    const draft = configs.find((c) => c.id === configId);
    if (!draft) throw new GuardrailError('NOT_FOUND', 'config nao encontrada');
    const published = await this.publishedConfig();
    return {
      fromVersion: published?.version ?? '-',
      toVersion: draft.version,
      changes: diffConfigs(published, draft)
    };
  }

  async simulate(configId: string, valorTotalCents: number): Promise<{
    valorTotalCents: number;
    porDeputado: Array<{ deputadoId: string; valorCents: number; deltaCents: number }>;
    porCarteira: Array<{ deputadoId: string; carteiraTipo: string; valorCents: number }>;
  }> {
    const configs = await this.store.listConfigs();
    const config = configs.find((c) => c.id === configId);
    if (!config) throw new GuardrailError('NOT_FOUND', 'config nao encontrada');
    const published = await this.publishedConfig();
    const gross = allocateByBp(valorTotalCents, config.deputados.map((d) => ({ id: d.deputadoId, bp: d.percentualBp })));
    const porDeputado = gross.map((g) => {
      const prev = published?.deputados.find((p) => p.deputadoId === g.id);
      const prevValor = prev ? Math.floor((valorTotalCents * prev.percentualBp) / 10000) : g.cents;
      return { deputadoId: g.id, valorCents: g.cents, deltaCents: g.cents - prevValor };
    });
    const porCarteira: Array<{ deputadoId: string; carteiraTipo: string; valorCents: number }> = [];
    for (const g of gross) {
      const dep = config.deputados.find((d) => d.deputadoId === g.id)!;
      const legs = allocateByBp(g.cents, dep.carteiras.map((c) => ({ id: c.tipo, bp: c.percentualBp })));
      for (const leg of legs) {
        porCarteira.push({ deputadoId: g.id, carteiraTipo: leg.id, valorCents: leg.cents });
      }
    }
    return { valorTotalCents, porDeputado, porCarteira };
  }

  async executeSplitRequest(req: ExecuteRequest): Promise<{
    txId: string;
    hash: string;
    allocations: ExecuteResult['allocations'];
    ledger: LedgerEvent[];
  }> {
    if (this.readOnly) {
      await this.audit(null, 'system', 'DENY', 'split.execute', null, 'READ_ONLY');
      throw new GuardrailError('READ_ONLY', 'operacao em curso (READ_ONLY)');
    }
    const deputados = await this.store.listDeputados();
    const published = await this.publishedConfig();
    const result = executeSplit(req, {
      getPublishedConfig: () => published,
      listDeputados: () => deputados
    });

    this.activeTxIds.add(result.txId);
    this.broadcastReadOnly();

    await this.store.appendLedger(result.events);
    const ledger = await this.store.listLedger(200);
    const txEvents = ledger.filter((e) => e.txId === result.txId).reverse();

    const failed: Array<{ deputadoId: string; expectedHash: string; actualHash: string }> = [];
    let prevLegHash = '0'.repeat(64);
    for (const alloc of result.allocations) {
      const recomputed = chainHash(prevLegHash, {
        txId: result.txId,
        deputadoId: alloc.deputadoId,
        brutoCents: alloc.brutoCents,
        liquidoCents: alloc.liquidoCents,
        retencaoCents: alloc.retencaoCents,
        escrowCents: alloc.escrowCents,
        taxCents: alloc.taxCents
      });
      prevLegHash = recomputed === alloc.hash ? alloc.hash : prevLegHash;
      if (recomputed === alloc.hash) {
        await this.store.setDeputadoAudit(alloc.deputadoId, 'ok');
      } else {
        failed.push({ deputadoId: alloc.deputadoId, expectedHash: alloc.hash, actualHash: recomputed });
        await this.store.setDeputadoAudit(alloc.deputadoId, 'fail');
      }
    }

    const fail = failed.length > 0;
    await this.store.markLedgerStatus(result.txId, fail ? 'fail' : 'ok');
    if (!fail) {
      const now = new Date().toISOString();
      for (const alloc of result.allocations) {
        await this.store.creditDeputado(alloc.deputadoId, alloc.liquidoCents, { valorCents: alloc.brutoCents, at: now });
        this.ws.broadcast(
          { type: 'balance_updated', payload: { deputadoId: alloc.deputadoId, saldoCents: result.balancesAfter.get(alloc.deputadoId) ?? 0, deltaCents: alloc.liquidoCents } },
          ['public', 'admin']
        );
      }
    } else {
      for (const f of failed) {
        this.ws.broadcast({ type: 'audit_failed', payload: { txId: result.txId, deputadoId: f.deputadoId, expectedHash: f.expectedHash, actualHash: f.actualHash } }, ['admin']);
      }
    }

    this.ws.broadcast(
      { type: 'split_executed', payload: { txId: result.txId, allocations: result.allocations, hash: result.hash } },
      ['public', 'admin']
    );

    this.activeTxIds.delete(result.txId);
    this.broadcastReadOnly();

    return { txId: result.txId, hash: result.hash, allocations: result.allocations, ledger: txEvents };
  }

  statusSummary(): { readOnly: boolean; pendingTxIds: string[] } {
    return { readOnly: this.readOnly, pendingTxIds: this.pendingTxIds };
  }
}

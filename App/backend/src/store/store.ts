import type { AuditEntry, Deputado, LedgerEvent, SplitConfig } from '../domain/types';

export interface Store {
  listDeputados(): Promise<Deputado[]>;
  getDeputado(id: string): Promise<Deputado | undefined>;
  creditDeputado(id: string, liquidoCents: number, repasse: { valorCents: number; at: string }): Promise<void>;
  setDeputadoAudit(id: string, status: Deputado['auditStatus']): Promise<void>;
  appendLedger(events: Omit<LedgerEvent, 'id'>[]): Promise<void>;
  listLedger(limit: number): Promise<LedgerEvent[]>;
  markLedgerStatus(txId: string, status: 'ok' | 'fail'): Promise<void>;
  listConfigs(): Promise<SplitConfig[]>;
  saveConfig(config: SplitConfig): Promise<void>;
  appendAudit(entry: Omit<AuditEntry, 'id'>): Promise<void>;
  listAudit(configId?: string | null): Promise<AuditEntry[]>;
}

export class InMemoryStore implements Store {
  private deputados: Deputado[] = [];
  private ledger: LedgerEvent[] = [];
  private ledgerSeq = 0;
  private configs: SplitConfig[] = [];
  private audit: AuditEntry[] = [];
  private auditSeq = 0;

  seedDeputados(deputados: Deputado[]): void {
    this.deputados = deputados;
  }

  async listDeputados(): Promise<Deputado[]> {
    return this.deputados.map((d) => ({ ...d, ultimoRepasse: d.ultimoRepasse ? { ...d.ultimoRepasse } : null }));
  }

  async getDeputado(id: string): Promise<Deputado | undefined> {
    const d = this.deputados.find((x) => x.id === id);
    return d ? { ...d, ultimoRepasse: d.ultimoRepasse ? { ...d.ultimoRepasse } : null } : undefined;
  }

  async creditDeputado(id: string, liquidoCents: number, repasse: { valorCents: number; at: string }): Promise<void> {
    const d = this.deputados.find((x) => x.id === id);
    if (!d) return;
    d.saldoCents += liquidoCents;
    d.ultimoRepasse = repasse;
  }

  async setDeputadoAudit(id: string, status: Deputado['auditStatus']): Promise<void> {
    const d = this.deputados.find((x) => x.id === id);
    if (d) d.auditStatus = status;
  }

  async appendLedger(events: Omit<LedgerEvent, 'id'>[]): Promise<void> {
    for (const e of events) {
      this.ledgerSeq += 1;
      this.ledger.push({ ...e, id: this.ledgerSeq });
    }
  }

  async listLedger(limit: number): Promise<LedgerEvent[]> {
    return this.ledger.slice(-limit).reverse();
  }

  async markLedgerStatus(txId: string, status: 'ok' | 'fail'): Promise<void> {
    for (const e of this.ledger) {
      if (e.txId === txId) e.status = status;
    }
  }

  async listConfigs(): Promise<SplitConfig[]> {
    return this.configs.map((c) => ({
      ...c,
      deputados: c.deputados.map((d) => ({ ...d, carteiras: d.carteiras.map((w) => ({ ...w })) }))
    }));
  }

  async saveConfig(config: SplitConfig): Promise<void> {
    const idx = this.configs.findIndex((c) => c.id === config.id);
    if (idx >= 0) this.configs[idx] = config;
    else this.configs.push(config);
  }

  async appendAudit(entry: Omit<AuditEntry, 'id'>): Promise<void> {
    this.auditSeq += 1;
    this.audit.push({ ...entry, id: this.auditSeq });
  }

  async listAudit(configId?: string | null): Promise<AuditEntry[]> {
    const filtered = configId ? this.audit.filter((a) => a.configId === configId) : this.audit;
    return [...filtered].reverse();
  }
}

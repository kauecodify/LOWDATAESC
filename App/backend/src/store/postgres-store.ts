import { Pool } from 'pg';
import type { AuditEntry, Deputado, LedgerEvent, SplitConfig } from '../domain/types';
import type { Store } from './store';

/**
 * Implementacao PostgreSQL do Store. Requer as migracoes de
 * backend/migrations aplicadas. Usada quando DATABASE_URL esta definido.
 */
export class PostgresStore implements Store {
  private pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, max: 10 });
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async listDeputados(): Promise<Deputado[]> {
    const res = await this.pool.query(
      'SELECT id, nome, partido, uf, saldo_cents, audit_status, ultimo_repasse_valor_cents, ultimo_repasse_at FROM deputados ORDER BY nome'
    );
    return res.rows.map((r: any) => ({
      id: r.id,
      nome: r.nome,
      partido: r.partido,
      uf: r.uf,
      saldoCents: Number(r.saldo_cents),
      auditStatus: r.audit_status,
      ultimoRepasse: r.ultimo_repasse_at
        ? { valorCents: Number(r.ultimo_repasse_valor_cents), at: new Date(r.ultimo_repasse_at).toISOString() }
        : null
    }));
  }

  async getDeputado(id: string): Promise<Deputado | undefined> {
    const all = await this.listDeputados();
    return all.find((d) => d.id === id);
  }

  async creditDeputado(id: string, liquidoCents: number, repasse: { valorCents: number; at: string }): Promise<void> {
    await this.pool.query(
      'UPDATE deputados SET saldo_cents = saldo_cents + $2, ultimo_repasse_valor_cents = $3, ultimo_repasse_at = $4 WHERE id = $1',
      [id, liquidoCents, repasse.valorCents, repasse.at]
    );
  }

  async setDeputadoAudit(id: string, status: Deputado['auditStatus']): Promise<void> {
    await this.pool.query('UPDATE deputados SET audit_status = $2 WHERE id = $1', [id, status]);
  }

  async appendLedger(events: Omit<LedgerEvent, 'id'>[]): Promise<void> {
    for (const e of events) {
      await this.pool.query(
        'INSERT INTO ledger_event (tx_id, deputado_id, deputado_nome, bruto_cents, liquido_cents, retencao_cents, escrow_cents, tax_cents, hash, status, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
        [e.txId, e.deputadoId, e.deputadoNome, e.brutoCents, e.liquidoCents, e.retencaoCents, e.escrowCents, e.taxCents, e.hash, e.status, e.createdAt]
      );
    }
  }

  async listLedger(limit: number): Promise<LedgerEvent[]> {
    const res = await this.pool.query('SELECT * FROM ledger_event ORDER BY id DESC LIMIT $1', [limit]);
    return res.rows.map((r: any) => ({
      id: Number(r.id),
      txId: r.tx_id,
      deputadoId: r.deputado_id,
      deputadoNome: r.deputado_nome,
      brutoCents: Number(r.bruto_cents),
      liquidoCents: Number(r.liquido_cents),
      retencaoCents: Number(r.retencao_cents),
      escrowCents: Number(r.escrow_cents),
      taxCents: Number(r.tax_cents),
      hash: r.hash,
      status: r.status,
      createdAt: new Date(r.created_at).toISOString()
    }));
  }

  async markLedgerStatus(txId: string, status: 'ok' | 'fail'): Promise<void> {
    await this.pool.query('UPDATE ledger_event SET status = $2 WHERE tx_id = $1', [txId, status]);
  }

  async listConfigs(): Promise<SplitConfig[]> {
    const res = await this.pool.query('SELECT * FROM split_config ORDER BY created_at');
    const configs: SplitConfig[] = [];
    for (const r of res.rows) {
      const deps = await this.pool.query(
        `SELECT d.deputado_id, d.percentual_bp,
                COALESCE(json_agg(json_build_object('tipo', c.carteira_tipo, 'carteiraId', c.carteira_id,
                  'percentualBp', c.percentual_bp, 'minBp', c.min_bp) ORDER BY c.carteira_tipo)
                  FILTER (WHERE c.carteira_tipo IS NOT NULL), '[]') AS carteiras
         FROM deputado_split d LEFT JOIN carteira_split c
           ON c.config_id = d.config_id AND c.deputado_id = d.deputado_id
         WHERE d.config_id = $1 GROUP BY d.deputado_id, d.percentual_bp`,
        [r.id]
      );
      configs.push({
        id: r.id,
        version: r.version,
        status: r.status,
        createdBy: r.created_by,
        approvedBy: r.approved_by,
        createdAt: new Date(r.created_at).toISOString(),
        publishedAt: r.published_at ? new Date(r.published_at).toISOString() : null,
        previousHash: r.previous_hash,
        hash: r.hash,
        signature: r.signature,
        submittedAt: r.submitted_at ? new Date(r.submitted_at).toISOString() : null,
        selfEditedBp: Boolean(r.self_edited_bp),
        deputados: deps.rows.map((d: any) => ({
          deputadoId: d.deputado_id,
          percentualBp: Number(d.percentual_bp),
          carteiras: d.carteiras.map((c: any) => ({
            tipo: c.tipo,
            carteiraId: c.carteiraId,
            percentualBp: Number(c.percentualBp),
            minBp: Number(c.minBp)
          }))
        }))
      });
    }
    return configs;
  }

  async saveConfig(config: SplitConfig): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO split_config (id, version, status, created_by, approved_by, created_at, published_at,
           previous_hash, hash, signature, submitted_at, self_edited_bp)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, approved_by = EXCLUDED.approved_by,
           published_at = EXCLUDED.published_at, previous_hash = EXCLUDED.previous_hash,
           hash = EXCLUDED.hash, signature = EXCLUDED.signature, submitted_at = EXCLUDED.submitted_at,
           self_edited_bp = EXCLUDED.self_edited_bp`,
        [config.id, config.version, config.status, config.createdBy, config.approvedBy, config.createdAt,
          config.publishedAt, config.previousHash, config.hash, config.signature, config.submittedAt, config.selfEditedBp]
      );
      await client.query('DELETE FROM deputado_split WHERE config_id = $1', [config.id]);
      await client.query('DELETE FROM carteira_split WHERE config_id = $1', [config.id]);
      for (const d of config.deputados) {
        await client.query('INSERT INTO deputado_split (config_id, deputado_id, percentual_bp) VALUES ($1,$2,$3)', [config.id, d.deputadoId, d.percentualBp]);
        for (const c of d.carteiras) {
          await client.query(
            'INSERT INTO carteira_split (config_id, deputado_id, carteira_tipo, carteira_id, percentual_bp, min_bp) VALUES ($1,$2,$3,$4,$5,$6)',
            [config.id, d.deputadoId, c.tipo, c.carteiraId, c.percentualBp, c.minBp]
          );
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async appendAudit(entry: Omit<AuditEntry, 'id'>): Promise<void> {
    await this.pool.query(
      'INSERT INTO split_audit (config_id, actor_id, action, field, from_value, to_value, momento, hash, prev_hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [entry.configId, entry.actorId, entry.action, entry.field, entry.fromValue, entry.toValue, entry.at, entry.hash, entry.prevHash]
    );
  }

  async listAudit(configId?: string | null): Promise<AuditEntry[]> {
    const res = configId
      ? await this.pool.query('SELECT * FROM split_audit WHERE config_id = $1 ORDER BY id DESC', [configId])
      : await this.pool.query('SELECT * FROM split_audit ORDER BY id DESC');
    return res.rows.map((r: any) => ({
      id: Number(r.id),
      configId: r.config_id,
      actorId: r.actor_id,
      action: r.action,
      field: r.field,
      fromValue: r.from_value,
      toValue: r.to_value,
      at: new Date(r.momento).toISOString(),
      hash: r.hash,
      prevHash: r.prev_hash
    }));
  }
}

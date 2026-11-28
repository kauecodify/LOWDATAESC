/**
 * Adaptador whitelabel Finanto (Grupo A - Originadores e Operadores de Credito / FIDCs).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao oauth2 e
 * chamadas REST reais contra https://sandbox.finanto.com.br/v1.
 * Capacidades: receivables, fidc_sync.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class FinantoAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('finanto'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'finanto',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: FinantoAdapter | null = null;

export function createFinantoAdapter(registry: PartnerRegistry): FinantoAdapter {
  if (!singleton) singleton = new FinantoAdapter(registry);
  return singleton;
}

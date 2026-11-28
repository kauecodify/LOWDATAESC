/**
 * Adaptador whitelabel FAZCred (Grupo A - Originadores e Operadores de Credito / FIDCs).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao api_key e
 * chamadas REST reais contra https://sandbox.fazcred.com.br/api/v2.
 * Capacidades: receivables, settlement_pix.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class FazcredAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('fazcred'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'fazcred',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: FazcredAdapter | null = null;

export function createFazcredAdapter(registry: PartnerRegistry): FazcredAdapter {
  if (!singleton) singleton = new FazcredAdapter(registry);
  return singleton;
}

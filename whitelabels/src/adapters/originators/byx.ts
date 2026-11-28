/**
 * Adaptador whitelabel Byx (Grupo A - Originadores e Operadores de Credito / FIDCs).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao oauth2 e
 * chamadas REST reais contra https://sandbox.byx.com.br/v1.
 * Capacidades: receivables, settlement_pix, fidc_sync.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class ByxAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('byx'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'byx',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: ByxAdapter | null = null;

export function createByxAdapter(registry: PartnerRegistry): ByxAdapter {
  if (!singleton) singleton = new ByxAdapter(registry);
  return singleton;
}

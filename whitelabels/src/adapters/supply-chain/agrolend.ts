/**
 * Adaptador whitelabel Agrolend (Grupo C - Supply Chain Finance e Ecossistemas B2B).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao oauth2 e
 * chamadas REST reais contra https://sandbox.agrolend.com.br/api/v1.
 * Capacidades: receivables, fidc_sync, escrow.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class AgrolendAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('agrolend'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'agrolend',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: AgrolendAdapter | null = null;

export function createAgrolendAdapter(registry: PartnerRegistry): AgrolendAdapter {
  if (!singleton) singleton = new AgrolendAdapter(registry);
  return singleton;
}

/**
 * Adaptador whitelabel TOTVS (Grupo C - Supply Chain Finance e Ecossistemas B2B).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao oauth2 e
 * chamadas REST reais contra https://sandbox.totvs.com.br/api/smc/v1.
 * Capacidades: receivables, fidc_sync, escrow.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class TotvsAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('totvs'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'totvs',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: TotvsAdapter | null = null;

export function createTotvsAdapter(registry: PartnerRegistry): TotvsAdapter {
  if (!singleton) singleton = new TotvsAdapter(registry);
  return singleton;
}

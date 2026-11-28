/**
 * Adaptador whitelabel Antecipa / CERC (Grupo C - Supply Chain Finance e Ecossistemas B2B).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao mtls e
 * chamadas REST reais contra https://sandbox.cerc.com.br/api/v1.
 * Capacidades: receivables, settlement_pix, fidc_sync, escrow, registrato.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class AntecipaCercAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('antecipa-cerc'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'antecipa-cerc',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: AntecipaCercAdapter | null = null;

export function createAntecipaCercAdapter(registry: PartnerRegistry): AntecipaCercAdapter {
  if (!singleton) singleton = new AntecipaCercAdapter(registry);
  return singleton;
}

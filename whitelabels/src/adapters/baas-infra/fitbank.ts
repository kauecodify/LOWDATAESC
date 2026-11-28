/**
 * Adaptador whitelabel FitBank (Grupo D - Infraestrutura BaaS, Custodia, SCD e Bureaus).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao api_key e
 * chamadas REST reais contra https://sandbox.fitbank.com.br/api/v2.
 * Capacidades: custody, settlement_pix, baas.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class FitbankAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('fitbank'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'fitbank',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: FitbankAdapter | null = null;

export function createFitbankAdapter(registry: PartnerRegistry): FitbankAdapter {
  if (!singleton) singleton = new FitbankAdapter(registry);
  return singleton;
}

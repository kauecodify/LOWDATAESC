/**
 * Adaptador whitelabel Celcoin (Grupo D - Infraestrutura BaaS, Custodia, SCD e Bureaus).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao oauth2 e
 * chamadas REST reais contra https://sandbox.celcoin.com.br/v1.
 * Capacidades: custody, settlement_pix, baas.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class CelcoinAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('celcoin'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'celcoin',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: CelcoinAdapter | null = null;

export function createCelcoinAdapter(registry: PartnerRegistry): CelcoinAdapter {
  if (!singleton) singleton = new CelcoinAdapter(registry);
  return singleton;
}

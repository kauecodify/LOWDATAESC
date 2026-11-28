/**
 * Adaptador whitelabel Dock (Grupo D - Infraestrutura BaaS, Custodia, SCD e Bureaus).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao oauth2 e
 * chamadas REST reais contra https://sandbox.dock.tech/api/v1.
 * Capacidades: custody, settlement_pix, baas, escrow.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class DockAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('dock'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'dock',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: DockAdapter | null = null;

export function createDockAdapter(registry: PartnerRegistry): DockAdapter {
  if (!singleton) singleton = new DockAdapter(registry);
  return singleton;
}

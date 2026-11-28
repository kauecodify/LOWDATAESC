/**
 * Adaptador whitelabel Matera (Grupo D - Infraestrutura BaaS, Custodia, SCD e Bureaus).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao mtls e
 * chamadas REST reais contra https://sandbox.matera.com.br/api/v1.
 * Capacidades: custody, fidc_sync, escrow, core_bancario.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class MateraAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('matera'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'matera',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: MateraAdapter | null = null;

export function createMateraAdapter(registry: PartnerRegistry): MateraAdapter {
  if (!singleton) singleton = new MateraAdapter(registry);
  return singleton;
}

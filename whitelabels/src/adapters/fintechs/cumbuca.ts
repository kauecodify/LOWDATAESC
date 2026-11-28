/**
 * Adaptador whitelabel Cumbuca (Grupo B - Fintechs e Plataformas de Distribuicao).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao api_key e
 * chamadas REST reais contra https://sandbox.cumbuca.com/api/v1.
 * Capacidades: receivables, settlement_pix.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class CumbucaAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('cumbuca'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'cumbuca',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: CumbucaAdapter | null = null;

export function createCumbucaAdapter(registry: PartnerRegistry): CumbucaAdapter {
  if (!singleton) singleton = new CumbucaAdapter(registry);
  return singleton;
}

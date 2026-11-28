/**
 * Adaptador whitelabel Solfacil (Grupo B - Fintechs e Plataformas de Distribuicao).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao api_key e
 * chamadas REST reais contra https://sandbox.solfacil.com.br/api/v1.
 * Capacidades: receivables, settlement_pix.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class SolfacilAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('solfacil'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'solfacil',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: SolfacilAdapter | null = null;

export function createSolfacilAdapter(registry: PartnerRegistry): SolfacilAdapter {
  if (!singleton) singleton = new SolfacilAdapter(registry);
  return singleton;
}

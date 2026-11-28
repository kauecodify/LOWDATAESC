/**
 * Adaptador whitelabel Nubank (Grupo B - Fintechs e Plataformas de Distribuicao).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao mtls e
 * chamadas REST reais contra https://sandbox.nubank.com.br/open-finance/v1.
 * Capacidades: receivables, settlement_pix, fidc_sync, escrow.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class NubankAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('nubank'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'nubank',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: NubankAdapter | null = null;

export function createNubankAdapter(registry: PartnerRegistry): NubankAdapter {
  if (!singleton) singleton = new NubankAdapter(registry);
  return singleton;
}

/**
 * Adaptador whitelabel QI Tech (Grupo D - Infraestrutura BaaS, Custodia, SCD e Bureaus).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao api_key e
 * chamadas REST reais contra https://sandbox.qitech.com.br/api/v1.
 * Capacidades: custody, escrow, settlement_pix, fidc_sync.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class QiTechAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('qi-tech'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'qi-tech',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: QiTechAdapter | null = null;

export function createQiTechAdapter(registry: PartnerRegistry): QiTechAdapter {
  if (!singleton) singleton = new QiTechAdapter(registry);
  return singleton;
}

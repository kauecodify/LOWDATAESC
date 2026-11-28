/**
 * Adaptador whitelabel Asaas (Grupo B - Fintechs e Plataformas de Distribuicao).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao api_key e
 * chamadas REST reais contra https://api-sandbox.asaas.com/v3.
 * Capacidades: receivables, settlement_pix, fidc_sync.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class AsaasAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('asaas'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'asaas',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: AsaasAdapter | null = null;

export function createAsaasAdapter(registry: PartnerRegistry): AsaasAdapter {
  if (!singleton) singleton = new AsaasAdapter(registry);
  return singleton;
}

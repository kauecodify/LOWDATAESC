/**
 * Adaptador whitelabel Raízes Microfinanças (Grupo A - Originadores e Operadores de Credito / FIDCs).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao api_key e
 * chamadas REST reais contra https://sandbox.raizesmicrofinancas.com.br/api.
 * Capacidades: receivables.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class RaizesMicrofinancasAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('raizes-microfinancas'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'raizes-microfinancas',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: RaizesMicrofinancasAdapter | null = null;

export function createRaizesMicrofinancasAdapter(registry: PartnerRegistry): RaizesMicrofinancasAdapter {
  if (!singleton) singleton = new RaizesMicrofinancasAdapter(registry);
  return singleton;
}

/**
 * Adaptador whitelabel Suno (Grupo A - Originadores e Operadores de Credito / FIDCs).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao api_key e
 * chamadas REST reais contra https://sandbox.suno.com.br/api/v1.
 * Capacidades: receivables, fidc_sync.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class SunoAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('suno'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'suno',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: SunoAdapter | null = null;

export function createSunoAdapter(registry: PartnerRegistry): SunoAdapter {
  if (!singleton) singleton = new SunoAdapter(registry);
  return singleton;
}

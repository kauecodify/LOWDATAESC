/**
 * Adaptador whitelabel Ártico Capital (Grupo A - Originadores e Operadores de Credito / FIDCs).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao mtls e
 * chamadas REST reais contra https://sandbox.articocapital.com.br/v1.
 * Capacidades: receivables, fidc_sync.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class ArticoCapitalAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('artico-capital'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'artico-capital',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: ArticoCapitalAdapter | null = null;

export function createArticoCapitalAdapter(registry: PartnerRegistry): ArticoCapitalAdapter {
  if (!singleton) singleton = new ArticoCapitalAdapter(registry);
  return singleton;
}

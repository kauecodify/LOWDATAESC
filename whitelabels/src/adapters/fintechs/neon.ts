/**
 * Adaptador whitelabel Neon (PgMais) (Grupo B - Fintechs e Plataformas de Distribuicao).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao oauth2 e
 * chamadas REST reais contra https://sandbox.neon.com.br/v1.
 * Capacidades: receivables, settlement_pix.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class NeonAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('neon'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'neon',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: NeonAdapter | null = null;

export function createNeonAdapter(registry: PartnerRegistry): NeonAdapter {
  if (!singleton) singleton = new NeonAdapter(registry);
  return singleton;
}

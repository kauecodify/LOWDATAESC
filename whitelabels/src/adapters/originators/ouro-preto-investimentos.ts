/**
 * Adaptador whitelabel Ouro Preto Investimentos (Grupo A - Originadores e Operadores de Credito / FIDCs).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao oauth2 e
 * chamadas REST reais contra https://sandbox.ouropretoinvest.com/v1.
 * Capacidades: receivables, fidc_sync, escrow.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class OuroPretoInvestimentosAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('ouro-preto-investimentos'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'ouro-preto-investimentos',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: OuroPretoInvestimentosAdapter | null = null;

export function createOuroPretoInvestimentosAdapter(registry: PartnerRegistry): OuroPretoInvestimentosAdapter {
  if (!singleton) singleton = new OuroPretoInvestimentosAdapter(registry);
  return singleton;
}

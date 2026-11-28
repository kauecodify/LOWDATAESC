/**
 * Adaptador whitelabel Avelloz Finance (Grupo A - Originadores e Operadores de Credito / FIDCs).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao mtls e
 * chamadas REST reais contra https://sandbox.avelloz.finance/v1.
 * Capacidades: receivables, settlement_pix, escrow.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class AvellozFinanceAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('avelloz-finance'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'avelloz-finance',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: AvellozFinanceAdapter | null = null;

export function createAvellozFinanceAdapter(registry: PartnerRegistry): AvellozFinanceAdapter {
  if (!singleton) singleton = new AvellozFinanceAdapter(registry);
  return singleton;
}

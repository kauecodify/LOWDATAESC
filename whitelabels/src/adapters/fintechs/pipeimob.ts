/**
 * Adaptador whitelabel PipeImob (Grupo B - Fintechs e Plataformas de Distribuicao).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao api_key e
 * chamadas REST reais contra https://sandbox.pipeimob.com.br/api.
 * Capacidades: receivables, escrow.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class PipeimobAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('pipeimob'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'pipeimob',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: PipeimobAdapter | null = null;

export function createPipeimobAdapter(registry: PartnerRegistry): PipeimobAdapter {
  if (!singleton) singleton = new PipeimobAdapter(registry);
  return singleton;
}

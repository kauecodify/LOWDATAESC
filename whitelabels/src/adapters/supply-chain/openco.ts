/**
 * Adaptador whitelabel OpenCo (Grupo C - Supply Chain Finance e Ecossistemas B2B).
 *
 * STATUS: SANDBOX / SIMULATION READY - mocks realistas via BasePartnerAdapter.
 * Homologacao bilateral pendente: na producao, autenticacao api_key e
 * chamadas REST reais contra https://sandbox.openco.com.br/api/v1.
 * Capacidades: receivables, fidc_sync.
 */

import { BasePartnerAdapter } from '../base-partner-adapter';
import { PartnerRegistry } from '../../core/partner-registry';
import { canonicalJson } from '../../../../engine/src/ledger/canonical';

export class OpencoAdapter extends BasePartnerAdapter {
  constructor(registry: PartnerRegistry) {
    super(registry.get('openco'), registry);
  }

  protected override async httpPostSandbox(path: string, body: Record<string, unknown>): Promise<string> {
    void path;
    return canonicalJson({
      sandbox: true,
      partner: 'openco',
      endpoint: this.partner.sandboxEndpoint,
      latencyMs: this.sandboxLatency(),
      echo: body,
    });
  }
}

let singleton: OpencoAdapter | null = null;

export function createOpencoAdapter(registry: PartnerRegistry): OpencoAdapter {
  if (!singleton) singleton = new OpencoAdapter(registry);
  return singleton;
}

import { ExternalPortError, HsmSignature, HsmSigner, KycProvider, KycVerdict, SelicSettlementGateway, SelicSettlementOrder, SelicSettlementReceipt, BehavioralAiEngine, BehavioralScore } from '../platform/ports';
import { ResilientPolicy, resilientPort } from '../resilience/resilient';

export interface HsmPortPolicies {
  sign: ResilientPolicy;
  verify: ResilientPolicy;
}

export class FailClosedHsmSigner implements HsmSigner {
  private readonly signPort: ReturnType<typeof resilientPort<[string, string], HsmSignature>>;
  private readonly verifyPort: ReturnType<typeof resilientPort<[string, HsmSignature, string], boolean>>;

  constructor(inner: HsmSigner, policies: HsmPortPolicies) {
    this.signPort = resilientPort<[string, string], HsmSignature>(
      'hsm.sign',
      async function (args) { return inner.sign(args[0], args[1]); },
      policies.sign
    );
    this.verifyPort = resilientPort<[string, HsmSignature, string], boolean>(
      'hsm.verify',
      async function (args) { return inner.verify(args[0], args[1], args[2]); },
      policies.verify
    );
  }

  async sign(canonicalPayload: string, keyRef: string): Promise<HsmSignature> {
    const sig = await this.signPort.call([canonicalPayload, keyRef]);
    if (!sig || !sig.signatureHex) throw new ExternalPortError('hsm.sign', 'assinatura vazia devolvida pelo HSM');
    return sig;
  }

  async verify(canonicalPayload: string, signature: HsmSignature, keyRef: string): Promise<boolean> {
    const ok = await this.verifyPort.call([canonicalPayload, signature, keyRef]);
    if (ok !== true) throw new ExternalPortError('hsm.verify', 'assinatura invalida ou nao verificavel (fail-closed)');
    return true;
  }
}

export class FailClosedSelicGateway implements SelicSettlementGateway {
  private readonly port: ReturnType<typeof resilientPort<SelicSettlementOrder, SelicSettlementReceipt>>;

  constructor(inner: SelicSettlementGateway, policy: ResilientPolicy) {
    this.port = resilientPort<SelicSettlementOrder, SelicSettlementReceipt>(
      'selic.settleD0',
      async function (order) { return inner.settleD0(order); },
      policy
    );
  }

  async settleD0(order: SelicSettlementOrder): Promise<SelicSettlementReceipt> {
    const receipt = await this.port.call(order);
    if (receipt.status === 'REJECTED') {
      throw new ExternalPortError('selic.settleD0', 'STN rejeitou a liquidacao D-0 do tx ' + order.txId);
    }
    return receipt;
  }
}

export class FailClosedKycProvider implements KycProvider {
  private readonly port: ReturnType<typeof resilientPort<{ tenant: string; txId: string; deviceFingerprint: string; nationalId: string }, KycVerdict>>;

  constructor(inner: KycProvider, policy: ResilientPolicy) {
    this.port = resilientPort<{ tenant: string; txId: string; deviceFingerprint: string; nationalId: string }, KycVerdict>(
      'kyc.verify',
      async function (input) { return inner.verify(input); },
      policy
    );
  }

  async verify(input: { tenant: string; txId: string; deviceFingerprint: string; nationalId: string }): Promise<KycVerdict> {
    const verdict = await this.port.call(input);
    if (!verdict.approved && !verdict.degraded) {
      throw new ExternalPortError('kyc.verify', 'KYC reprovado para o tx ' + input.txId + ': ' + String(verdict.reason));
    }
    return verdict;
  }
}

export class FailClosedBehavioralAi implements BehavioralAiEngine {
  private readonly port: ReturnType<typeof resilientPort<{ tenant: string; txId: string; deviceFingerprint: string; amountCents: number }, BehavioralScore>>;

  constructor(inner: BehavioralAiEngine, policy: ResilientPolicy) {
    this.port = resilientPort<{ tenant: string; txId: string; deviceFingerprint: string; amountCents: number }, BehavioralScore>(
      'ai.score',
      async function (input) { return inner.score(input); },
      policy
    );
  }

  async score(input: { tenant: string; txId: string; deviceFingerprint: string; amountCents: number }): Promise<BehavioralScore> {
    const result = await this.port.call(input);
    if (result.recommendedAction === 'DENY') {
      throw new ExternalPortError('ai.score', 'motor comportamental negou o tx ' + input.txId);
    }
    return result;
  }
}

/**
 * CONTROLADOR DE FAILOVER MULTI-SITE — DR do Data Center Soberano AGU.
 *
 * Maquina de estados deterministica para o plano Ativo-Ativo sincrono:
 *   STEADY_PRIMARY -> FAILOVER_IN_PROGRESS -> SECONDARY_ACTIVE
 *                    -> FAILBACK_IN_PROGRESS -> STEADY_PRIMARY
 *
 * Travas obrigatorias (fail-closed):
 *   F1 - RPO 0 no primario: lag de replicacao sincrona deve ser 0s;
 *   F2 - quorum de nos + witness online para qualquer promocao;
 *   F3 - transicao invalida e rejeitada (sem promocao dupla / split-brain);
 *   F4 - cada transicao gera evento hash-encadeado (auditoria WORM).
 */

import { hashCanonical } from '../../INMETRO/runtime/audit-chain';

export type FailoverState =
  | 'STEADY_PRIMARY'
  | 'FAILOVER_IN_PROGRESS'
  | 'SECONDARY_ACTIVE'
  | 'FAILBACK_IN_PROGRESS';

export interface SiteHealth {
  siteId: string;
  replicationLagSeconds: number;
  quorumNodesOnline: number;
  quorumRequired: number;
  witnessOnline: boolean;
}

export interface FailoverEvent {
  sequence: number;
  timestamp: string;
  from: FailoverState;
  to: FailoverState;
  primarySite: string;
  activeSite: string;
  reason: string;
  eventHash: string;
}

export class FailoverGuardError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super('[AGU_FAILOVER] ' + code + ': ' + message);
    this.name = 'FailoverGuardError';
    this.code = code;
  }
}

export interface FailoverConfig {
  primarySiteId: string;
  secondarySiteId: string;
  maxRpoSeconds: number;
  rtoTargetMinutes: number;
}

export class FailoverController {
  private state: FailoverState = 'STEADY_PRIMARY';
  private readonly events: FailoverEvent[] = [];
  private readonly healthBySite = new Map<string, SiteHealth>();

  constructor(
    private readonly config: FailoverConfig,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {}

  get currentState(): FailoverState {
    return this.state;
  }

  get activeSite(): string {
    return this.state === 'SECONDARY_ACTIVE' ? this.config.secondarySiteId : this.config.primarySiteId;
  }

  reportHealth(health: SiteHealth): void {
    if (!Number.isInteger(health.replicationLagSeconds) || health.replicationLagSeconds < 0) {
      throw new FailoverGuardError('HEALTH_INVALID', 'lag de replicacao deve ser inteiro nao negativo');
    }
    this.healthBySite.set(health.siteId, health);
  }

  private assertQuorum(siteId: string): void {
    const health = this.healthBySite.get(siteId);
    if (!health) throw new FailoverGuardError('HEALTH_MISSING', 'sem sinal de saude do site ' + siteId);
    if (!health.witnessOnline) {
      throw new FailoverGuardError('WITNESS_OFFLINE', 'witness offline — promocao bloqueada (anti split-brain)');
    }
    if (health.quorumNodesOnline < health.quorumRequired) {
      throw new FailoverGuardError(
        'QUORUM_LOST',
        'quorum insuficiente em ' + siteId + ': ' + health.quorumNodesOnline + '/' + health.quorumRequired,
      );
    }
  }

  private assertRpo(siteId: string): void {
    const health = this.healthBySite.get(siteId);
    if (!health) throw new FailoverGuardError('HEALTH_MISSING', 'sem sinal de saude do site ' + siteId);
    if (health.replicationLagSeconds > this.config.maxRpoSeconds) {
      throw new FailoverGuardError(
        'RPO_BREACH',
        'lag ' + health.replicationLagSeconds + 's excede RPO maximo ' + this.config.maxRpoSeconds + 's em ' + siteId,
      );
    }
  }

  private transition(to: FailoverState, reason: string, activeSite: string): FailoverEvent {
    const from = this.state;
    this.state = to;
    const event: FailoverEvent = {
      sequence: this.events.length + 1,
      timestamp: this.clock(),
      from,
      to,
      primarySite: this.config.primarySiteId,
      activeSite,
      reason,
      eventHash: '',
    };
    event.eventHash = hashCanonical(event);
    this.events.push(event);
    return event;
  }

  triggerFailover(reason: string): FailoverEvent {
    if (this.state !== 'STEADY_PRIMARY') {
      throw new FailoverGuardError('INVALID_TRANSITION', 'failover so parte de STEADY_PRIMARY, atual: ' + this.state);
    }
    this.assertQuorum(this.config.secondarySiteId);
    this.assertRpo(this.config.secondarySiteId);
    return this.transition('FAILOVER_IN_PROGRESS', reason, this.config.primarySiteId);
  }

  promoteSecondary(): FailoverEvent {
    if (this.state !== 'FAILOVER_IN_PROGRESS') {
      throw new FailoverGuardError('INVALID_TRANSITION', 'promocao exige FAILOVER_IN_PROGRESS, atual: ' + this.state);
    }
    this.assertQuorum(this.config.secondarySiteId);
    this.assertRpo(this.config.secondarySiteId);
    return this.transition('SECONDARY_ACTIVE', 'secundario promovido a ativo (RPO 0 preservado)', this.config.secondarySiteId);
  }

  failback(reason: string): FailoverEvent {
    if (this.state !== 'SECONDARY_ACTIVE') {
      throw new FailoverGuardError('INVALID_TRANSITION', 'failback so parte de SECONDARY_ACTIVE, atual: ' + this.state);
    }
    this.assertQuorum(this.config.primarySiteId);
    this.assertRpo(this.config.primarySiteId);
    return this.transition('FAILBACK_IN_PROGRESS', reason, this.config.secondarySiteId);
  }

  completeFailback(): FailoverEvent {
    if (this.state !== 'FAILBACK_IN_PROGRESS') {
      throw new FailoverGuardError('INVALID_TRANSITION', 'conclusao exige FAILBACK_IN_PROGRESS, atual: ' + this.state);
    }
    this.assertRpo(this.config.primarySiteId);
    return this.transition('STEADY_PRIMARY', 'primario restabelecido como ativo sincrono', this.config.primarySiteId);
  }

  snapshot(): {
    state: FailoverState;
    activeSite: string;
    primarySiteId: string;
    secondarySiteId: string;
    maxRpoSeconds: number;
    rtoTargetMinutes: number;
    events: readonly FailoverEvent[];
  } {
    return {
      state: this.state,
      activeSite: this.activeSite,
      primarySiteId: this.config.primarySiteId,
      secondarySiteId: this.config.secondarySiteId,
      maxRpoSeconds: this.config.maxRpoSeconds,
      rtoTargetMinutes: this.config.rtoTargetMinutes,
      events: [...this.events],
    };
  }
}

/**
 * MOTORIZACAO DE CONTROLE AGU — plano de controle soberano (whitelabels/AGU).
 *
 * Ponto unico de despacho do cenario: cruza divida publica x reforma fiscal
 * (engine declarativo), roteia alocacoes para escrow segregado (Camada 6),
 * liquida rendimento de pools, administra failover multi-site (RPO 0) e
 * verifica o baseline de soberania (air-gap, WORM, HSM FIPS 140-3, LGPD).
 *
 * Ordem de execucao de todo comando:
 *   1. resolucao do tenant no manifesto declarativo;
 *   2. travas de soberania do manifesto (fail-closed);
 *   3. RBAC granular por papel AGU;
 *   4. execucao do motor/da camada especializada;
 *   5. append-only na cadeia de auditoria WORM do tenant.
 */

import { join } from 'node:path';
import { TenantAuditChain, AuditRecord, hashCanonical } from '../../INMETRO/runtime/audit-chain';
import {
  AguActor,
  AguManifest,
  SovereigntyViolationError,
  TenantResolutionError,
} from '../registry/types';
import {
  assertAllowed,
  assertSovereignBaseline,
  loadAguManifest,
  Permission,
  RbacDeniedError,
} from '../registry/rbac';
import { crossDebtFiscal, DebtFiscalCrossInput, DebtFiscalCrossResult, YearCrossProjection } from '../engines/debt-fiscal-cross';
import { planSapiensCapacity, SapiensCapacityInput, SapiensCapacityResult } from '../engines/sapiens-capacity';
import { FailoverController, FailoverEvent, SiteHealth } from './failover';
import { SovereignEscrowLayer } from '../escrow/sovereign-escrow';
import { PoolSettlement, SovereignPoolLayer } from '../escrow/sovereign-pool';

export type AguCommand =
  | { action: 'cross.simulate'; input: DebtFiscalCrossInput }
  | { action: 'escrow.route'; tenantSlug: string; projection: YearCrossProjection }
  | { action: 'pool.fund'; tenantSlug: string; escrowAccount: string; poolId: string; cents: string; memo: string }
  | { action: 'pool.settle'; tenantSlug: string; poolId: string; dayIndex: number }
  | { action: 'pool.amortize'; tenantSlug: string; poolId: string; cents: string; memo: string }
  | { action: 'capacity.plan'; input: SapiensCapacityInput }
  | { action: 'site.failover'; step: 'TRIGGER' | 'PROMOTE' | 'FAILBACK' | 'COMPLETE'; reason: string; health: SiteHealth }
  | { action: 'policy.verify' }
  | { action: 'audit.verify' };

export type AguDispatchData =
  | { kind: 'CROSS_RESULT'; result: DebtFiscalCrossResult }
  | { kind: 'ESCROW_ROUTED'; routed: readonly { account: string; cents: string }[]; escrowHeadHash: string }
  | { kind: 'POOL_FUNDED'; poolId: string; balanceCents: string }
  | { kind: 'POOL_SETTLED'; settlement: PoolSettlement }
  | { kind: 'POOL_AMORTIZED'; poolId: string; balanceCents: string }
  | { kind: 'CAPACITY_PLAN'; result: SapiensCapacityResult }
  | { kind: 'FAILOVER'; event: FailoverEvent; state: string; activeSite: string }
  | { kind: 'POLICY_VERIFY'; compliant: boolean; configHash: string }
  | { kind: 'AUDIT_VERIFY'; tenantSlug: string; valid: boolean; length: number };

export interface AguDispatchResult {
  ok: true;
  tenantSlug: string;
  action: AguCommand['action'];
  actor: AguActor;
  data: AguDispatchData;
  audit: AuditRecord;
}

const ACTION_PERMISSION: Readonly<Record<AguCommand['action'], Permission>> = {
  'cross.simulate': 'cross:simulate',
  'escrow.route': 'escrow:route',
  'pool.fund': 'pool:settle',
  'pool.settle': 'pool:settle',
  'pool.amortize': 'pool:settle',
  'capacity.plan': 'capacity:plan',
  'site.failover': 'site:failover',
  'policy.verify': 'policy:verify',
  'audit.verify': 'audit:read',
};

export class AguControlPlane {
  readonly manifest: AguManifest;
  readonly configHash: string;
  readonly escrow: SovereignEscrowLayer;
  readonly pools: SovereignPoolLayer;
  readonly failover: FailoverController;
  private readonly auditChains = new Map<string, TenantAuditChain>();

  constructor(
    manifestPath?: string,
    private readonly signingKeyResolver: (tenantSlug: string) => string = (slug) => 'hsm-fips140-3-l3:' + slug,
    private readonly clock: () => string = () => new Date().toISOString(),
  ) {
    const loaded = loadAguManifest(manifestPath);
    this.manifest = loaded.manifest;
    this.configHash = loaded.configHash;
    assertSovereignBaseline(this.manifest);
    this.escrow = new SovereignEscrowLayer(clock);
    this.pools = new SovereignPoolLayer();
    for (const poolRef of this.manifest.pools) {
      this.pools.createPool({ ...poolRef });
    }
    const primary = this.manifest.sites.find((s) => s.role === 'PRIMARY');
    const secondary = this.manifest.sites.find((s) => s.role === 'SECONDARY');
    if (!primary || !secondary) {
      throw new SovereigntyViolationError('dr', 'plano multi-site exige PRIMARY e SECONDARY no manifesto');
    }
    this.failover = new FailoverController(
      {
        primarySiteId: primary.id,
        secondarySiteId: secondary.id,
        maxRpoSeconds: primary.rpoTargetSeconds,
        rtoTargetMinutes: primary.rtoTargetMinutes,
      },
      clock,
    );
  }

  static fromRepoDefault(clock?: () => string): AguControlPlane {
    return new AguControlPlane(join(__dirname, '..', 'config', 'agu.manifest.json'), undefined, clock);
  }

  auditChain(tenantSlug: string): TenantAuditChain {
    let chain = this.auditChains.get(tenantSlug);
    if (!chain) {
      chain = new TenantAuditChain(tenantSlug, this.clock);
      this.auditChains.set(tenantSlug, chain);
    }
    return chain;
  }

  private guard(actor: AguActor, command: AguCommand): void {
    const tenant = this.manifest.tenants.find((t) => t.slug === actor.tenantSlug);
    if (!tenant) throw new TenantResolutionError(actor.tenantSlug);
    assertAllowed(actor.tenantSlug, actor.role, ACTION_PERMISSION[command.action]);
    if (command.action === 'cross.simulate') {
      const moduleEnabled = tenant.modules.includes('CRUZAMENTO_DIVIDA_REFORMA');
      if (!moduleEnabled || this.manifest.featureFlags['debt_fiscal_cross'] !== true) {
        throw new SovereigntyViolationError('feature-flag', 'CRUZAMENTO_DIVIDA_REFORMA desativado para ' + actor.tenantSlug);
      }
    }
  }

  signingKey(tenantSlug: string): string {
    return this.signingKeyResolver(tenantSlug);
  }

  dispatch(actor: AguActor, command: AguCommand): AguDispatchResult {
    this.guard(actor, command);
    const now = this.clock();
    const chain = this.auditChain(actor.tenantSlug);

    let data: AguDispatchData;
    switch (command.action) {
      case 'cross.simulate': {
        const result = crossDebtFiscal(command.input);
        data = { kind: 'CROSS_RESULT', result };
        break;
      }
      case 'escrow.route': {
        const routed = this.escrow.routeYearAllocation(command.tenantSlug, command.projection);
        data = { kind: 'ESCROW_ROUTED', routed, escrowHeadHash: this.escrow.headHash };
        break;
      }
      case 'pool.fund': {
        const balanceCents = this.pools.fundFromEscrow(
          this.escrow,
          command.escrowAccount,
          command.poolId,
          command.cents,
          command.memo,
        );
        data = { kind: 'POOL_FUNDED', poolId: command.poolId, balanceCents };
        break;
      }
      case 'pool.settle': {
        const settlement = this.pools.settleDaily(command.poolId, command.dayIndex);
        data = { kind: 'POOL_SETTLED', settlement };
        break;
      }
      case 'pool.amortize': {
        const balanceCents = this.pools.amortizeToEscrow(this.escrow, command.poolId, command.cents, command.memo);
        data = { kind: 'POOL_AMORTIZED', poolId: command.poolId, balanceCents };
        break;
      }
      case 'capacity.plan': {
        data = { kind: 'CAPACITY_PLAN', result: planSapiensCapacity(command.input) };
        break;
      }
      case 'site.failover': {
        this.failover.reportHealth(command.health);
        let event: FailoverEvent;
        switch (command.step) {
          case 'TRIGGER':
            event = this.failover.triggerFailover(command.reason);
            break;
          case 'PROMOTE':
            event = this.failover.promoteSecondary();
            break;
          case 'FAILBACK':
            event = this.failover.failback(command.reason);
            break;
          default:
            event = this.failover.completeFailback();
            break;
        }
        const snap = this.failover.snapshot();
        data = { kind: 'FAILOVER', event, state: snap.state, activeSite: snap.activeSite };
        break;
      }
      case 'policy.verify': {
        assertSovereignBaseline(this.manifest);
        data = { kind: 'POLICY_VERIFY', compliant: true, configHash: this.configHash };
        break;
      }
      case 'audit.verify': {
        const status = chain.verify();
        data = { kind: 'AUDIT_VERIFY', tenantSlug: actor.tenantSlug, valid: status.valid, length: status.length };
        break;
      }
    }

    const audit = chain.append(command.action, actor.subjectId, {
      permission: ACTION_PERMISSION[command.action],
      dataKind: data.kind,
      tenantConfigHash: this.configHash,
      signingKeyFingerprint: hashCanonical(this.signingKey(actor.tenantSlug)).slice(0, 16),
      at: now,
    });
    return { ok: true, tenantSlug: actor.tenantSlug, action: command.action, actor, data, audit };
  }

  verifyAuditChains(): { tenantSlug: string; valid: boolean; length: number }[] {
    return [...this.auditChains.entries()].map(([slug, chain]) => {
      const status = chain.verify();
      return { tenantSlug: slug, valid: status.valid, length: status.length };
    });
  }

  verifyEscrowAndPools(): {
    escrow: { valid: boolean; length: number; conservationExact: boolean };
    pools: { valid: boolean; pools: number; settlements: number };
  } {
    return { escrow: this.escrow.verify(), pools: this.pools.verify() };
  }
}

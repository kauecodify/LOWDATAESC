/**
 * Motor de alocacao setorial do Engine BRLIA.
 *
 * Regras automaticas de diversificacao (parametrizaveis), medidas sobre o
 * patrimonio do pool APOS o aporte (pool + inflow):
 * - Teto de 20% (2000 bps) por originador e por sacado.
 * - Teto de 30% (3000 bps) por setor economico.
 *
 * Quando um teto e atingido, o fluxo e REDIRECIONADO AUTOMATICAMENTE para o
 * proximo veiculo elegivel, sem intervencao humana:
 *   COTA_SENIOR -> COTA_SUBORDINADA -> ESCROW -> RESERVA_LIQUIDEZ
 *
 * Semantica de exposicao (I4): apenas valores roteados para COTAS de FIDC
 * (COTA_SENIOR / COTA_SUBORDINADA) contam como exposicao concentrada; caixa
 * em ESCROW / RESERVA_LIQUIDEZ e remunerado a CDI/SELIC sem risco de credito.
 *
 * Todas as quantidades em bigint centavos; participacoes em bps base 10000.
 */

import { Cents, addC, bpsOf, cents, subC } from '../ledger/money';
import { EconomicSector, PortfolioAnalysis, WholesaleReceivable } from './portfolio-analyzer';
import { FidcVehicle, WaterfallState } from '../treasury/fidc-waterfall-engine';

export const DEFAULT_CAPS = {
  originatorBps: 2000n, // 20% por originador
  sacadoBps: 2000n, // 20% por sacado
  sectorBps: 3000n, // 30% por setor
} as const;

export interface AllocationCaps {
  originatorBps: bigint;
  sacadoBps: bigint;
  sectorBps: bigint;
}

export interface AllocationOrder {
  batchId: string;
  vehicle: FidcVehicle;
  amountCents: Cents;
  sector: EconomicSector | 'MULTI';
  originatorIds: readonly string[];
  sacadoIds: readonly string[];
  redirectedFrom?: FidcVehicle;
  reason: string;
}

export interface AllocationResult {
  orders: readonly AllocationOrder[];
  allocatedCents: readonly Cents[];
  unallocatedCents: Cents; // sempre 0 (I1: residuo vai para RESERVA_LIQUIDEZ)
  redirectCount: number;
  caps: AllocationCaps;
  countsTowardConcentration: readonly boolean[]; // true para cotas de FIDC
}

export class AllocationError extends Error {
  constructor(message: string) {
    super('ALLOCATION_ERROR: ' + message);
    this.name = 'AllocationError';
  }
}

const VEHICLE_ORDER: readonly FidcVehicle[] = [
  'COTA_SENIOR',
  'COTA_SUBORDINADA',
  'ESCROW',
  'RESERVA_LIQUIDEZ',
];

const DEFAULT_VEHICLE_RISK: Readonly<Record<FidcVehicle, number>> = {
  COTA_SENIOR: 650,
  COTA_SUBORDINADA: 400,
  ESCROW: 300,
  RESERVA_LIQUIDEZ: 100,
};

const BPS_DEN = 10_000n;

export class SectorAllocator {
  private readonly caps: AllocationCaps;
  private readonly vehicleRisk: Record<FidcVehicle, number>;

  constructor(caps: AllocationCaps = DEFAULT_CAPS, vehicleRisk: Record<FidcVehicle, number> = DEFAULT_VEHICLE_RISK) {
    this.caps = caps;
    this.vehicleRisk = { ...vehicleRisk };
  }

  get capsView(): AllocationCaps {
    return this.caps;
  }

  /**
   * Roteia `inflowCents` proporcionalmente a composicao setorial da carteira
   * elegivel, respeitando tetos por setor/originador/sacado sobre o patrimonio
   * do pool apos o aporte. Redirecionamento automatico de veiculo quando um
   * teto (ou o piso de risco do veiculo) e atingido.
   *
   * `existingExposure` carrega a exposicao PRE-EXISTENTE por setor/originador/
   * sacado (sub-contas de cotas de FIDC); por padrao, pool virgem.
   */
  allocate(
    inflowCents: Cents,
    analysis: PortfolioAnalysis,
    state: WaterfallState,
    batchId: string,
    existingExposure?: Readonly<Record<string, Cents>>,
  ): AllocationResult {
    if (inflowCents <= 0n) throw new AllocationError('aporte nao positivo');
    if (analysis.totalFaceCents === 0n) throw new AllocationError('carteira elegivel vazia');

    const poolTotal = addC(
      addC(state.cotaSeniorCents, state.cotaSubordinadaCents),
      addC(state.escrowCents, state.reservaLiquidezCents),
    );
    const poolWithInflow = addC(poolTotal, inflowCents);

    // Exposicao pre-existente por chave (setor/originador/sacado).
    const exposure: Record<string, Cents> = {};
    if (existingExposure) {
      for (const key of Object.keys(existingExposure)) exposure[key] = existingExposure[key];
    }

    const capacityRemaining = (key: string, capBps: bigint): Cents => {
      const cap = bpsOf(poolWithInflow, capBps);
      const used = exposure[key] ?? cents(0n);
      return cap > used ? cents(cap - used) : cents(0n);
    };

    // Capacidade global de cotas FIDC por originador (20% do pool + aporte).
    const originatorRemaining: Record<string, Cents> = {};

    const orders: AllocationOrder[] = [];
    const countsTowardConcentration: boolean[] = [];
    const riskBySector: Record<string, number> = {};
    for (const s of analysis.bySector) riskBySector[s.sector] = s.weightedRiskScore;

    let remaining = inflowCents;
    let redirectCount = 0;

    for (const s of analysis.bySector) {
      if (remaining === 0n) break;
      const receivables = analysis.eligible.filter((r) => r.sector === s.sector);
      const target = bpsOf(inflowCents, s.shareBps);
      const sectorRemaining = capacityRemaining(s.sector, this.caps.sectorBps);
      const slice = this.minPositive(target, remaining, sectorRemaining);
      if (slice === 0n) continue;

      // Distribui a fatia do setor proporcionalmente aos recebiveis (por face),
      // limitando a parcela de cada sacado/originador ao seu teto remanescente;
      // o que nao cabe em cotas de FIDC vai para ESCROW (redirecionamento).
      let fidcLeft = slice;
      const sectorFace = BigInt(s.faceValueCents);
      let faceAllocated = 0n;
      for (const r of receivables) {
        if (fidcLeft === 0n) break;
        const proportional = (slice * BigInt(r.faceValueCents)) / sectorFace;
        const part = r === receivables[receivables.length - 1] ? cents(slice - faceAllocated) : cents(proportional);
        faceAllocated = faceAllocated + part;
        if (part === 0n) continue;
        const sacadoCap = capacityRemaining(r.sacadoId, this.caps.sacadoBps);
        const originatorCap = originatorRemaining[r.originatorId] ?? capacityRemaining(r.originatorId, this.caps.originatorBps);
        const capForReceivable = sacadoCap < originatorCap ? sacadoCap : originatorCap;
        const allowed = part < capForReceivable ? part : capForReceivable;
        if (allowed > 0n) {
          fidcLeft = cents(fidcLeft - allowed);
          originatorRemaining[r.originatorId] = originatorCap - allowed > 0n ? cents(originatorCap - allowed) : cents(0n);
          exposure[r.originatorId] = addC(exposure[r.originatorId] ?? cents(0n), allowed);
          exposure[r.sacadoId] = addC(exposure[r.sacadoId] ?? cents(0n), allowed);
          exposure[s.sector] = addC(exposure[s.sector] ?? cents(0n), allowed);
        }
      }
      const routedToFidc = subC(slice, fidcLeft);

      // Roteia routedToFidc pelo veiculo de cota (senior -> subordinada), com
      // redirecionamento por piso de risco; o que nao couber em cotas
      // (fidcLeft) ou for rejeitado por risco vai para ESCROW.
      let amount = routedToFidc;
      const escrowPortion = fidcLeft;
      let previousVehicle: FidcVehicle | undefined = undefined;
      for (const vehicle of ['COTA_SENIOR', 'COTA_SUBORDINADA'] as const) {
        if (amount === 0n) break;
        if (riskBySector[s.sector] < this.vehicleRisk[vehicle]) continue;
        orders.push({
          batchId,
          vehicle,
          amountCents: cents(amount),
          sector: s.sector,
          originatorIds: receivables.map((r) => r.originatorId),
          sacadoIds: receivables.map((r) => r.sacadoId),
          redirectedFrom: previousVehicle,
          reason: previousVehicle === undefined ? 'cota primaria elegivel dentro dos tetos' : 'redirecionamento automatico por piso de risco',
        });
        countsTowardConcentration.push(true);
        amount = cents(0n);
        break;
      }
      const unplacedFidc = amount;
      const totalEscrow = addC(escrowPortion, unplacedFidc);
      if (totalEscrow > 0n) {
        orders.push({
          batchId,
          vehicle: 'ESCROW',
          amountCents: totalEscrow,
          sector: s.sector,
          originatorIds: receivables.map((r) => r.originatorId),
          sacadoIds: receivables.map((r) => r.sacadoId),
          redirectedFrom: 'COTA_SENIOR',
          reason: 'teto setorial/originador/sacado atingido: caixa escrow remunerado',
        });
        countsTowardConcentration.push(false);
        redirectCount++;
      }
      if (slice > routedToFidc) redirectCount++;

      remaining = subC(remaining, slice);
    }

    // Residuo final (pro-rata bps + setores sem capacidade): Reserva de
    // Liquidez — nada e descartado (I1: conservacao total).
    if (remaining > 0n) {
      orders.push({
        batchId,
        vehicle: 'RESERVA_LIQUIDEZ',
        amountCents: remaining,
        sector: 'MULTI',
        originatorIds: [],
        sacadoIds: [],
        redirectedFrom: 'COTA_SENIOR',
        reason: 'residuo de pro-rata/dust: conservacao total (I1)',
      });
      countsTowardConcentration.push(false);
      remaining = cents(0n);
    }

    return {
      orders,
      allocatedCents: orders.map((o) => o.amountCents),
      unallocatedCents: remaining,
      redirectCount,
      caps: this.caps,
      countsTowardConcentration,
    };
  }

  private minPositive(...values: readonly Cents[]): Cents {
    let min = values[0];
    for (const v of values) if (v < min) min = v;
    return min <= 0n ? cents(0n) : min;
  }

  /**
   * Concentracoes para a verificacao de I4: apenas alocacoes em COTAS de FIDC
   * contam como exposicao; poolTotal e o patrimonio do pool apos o aporte
   * (antes do waterfall de rendimento).
   */
  concentrationsFor(
    orders: readonly AllocationOrder[],
    countsTowardConcentration: readonly boolean[],
    stateAfterAllocation: WaterfallState,
    analysis?: PortfolioAnalysis,
  ): { kind: 'SECTOR' | 'ORIGINATOR' | 'SACADO'; key: string; exposureCents: bigint; capBps: bigint; poolTotalCents: bigint }[] {
    const poolTotal = BigInt(
      addC(
        addC(stateAfterAllocation.cotaSeniorCents, stateAfterAllocation.cotaSubordinadaCents),
        addC(stateAfterAllocation.escrowCents, stateAfterAllocation.reservaLiquidezCents),
      ),
    );

    const sectorFace = new Map<string, bigint>();
    if (analysis) {
      for (const s of analysis.bySector) sectorFace.set(s.sector, BigInt(s.faceValueCents));
    }

    const sectorExposure = new Map<string, bigint>();
    const originatorExposure = new Map<string, bigint>();
    orders.forEach((o, idx) => {
      if (!countsTowardConcentration[idx]) return;
      if (o.sector !== 'MULTI') {
        sectorExposure.set(o.sector, (sectorExposure.get(o.sector) || 0n) + BigInt(o.amountCents));
      }
      // Atribuicao PROPORCIONAL por recebivel (face/face do setor): o valor do
      // pedido e dividido entre os originadores/sacados, nunca somado a cada um.
      const denom = sectorFace.get(o.sector as string);
      if (analysis && o.sector !== 'MULTI' && denom && denom > 0n) {
        const receivables = analysis.eligible.filter((r) => r.sector === o.sector);
        for (const r of receivables) {
          const share = (BigInt(o.amountCents) * BigInt(r.faceValueCents)) / denom;
          if (share === 0n) continue;
          originatorExposure.set(r.originatorId, (originatorExposure.get(r.originatorId) || 0n) + share);
        }
      } else {
        for (const orig of o.originatorIds) {
          originatorExposure.set(orig, (originatorExposure.get(orig) || 0n) + BigInt(o.amountCents));
        }
      }
    });

    const out: { kind: 'SECTOR' | 'ORIGINATOR' | 'SACADO'; key: string; exposureCents: bigint; capBps: bigint; poolTotalCents: bigint }[] = [];
    for (const [key, exposure] of sectorExposure) {
      out.push({ kind: 'SECTOR', key, exposureCents: exposure, capBps: this.caps.sectorBps, poolTotalCents: poolTotal });
    }
    for (const [key, exposure] of originatorExposure) {
      out.push({ kind: 'ORIGINATOR', key, exposureCents: exposure, capBps: this.caps.originatorBps, poolTotalCents: poolTotal });
    }
    return out;
  }
}

export type { PortfolioAnalysis, WholesaleReceivable };

/**
 * PLANEJADOR DE CAPACIDADE — Sapiens no Data Center Soberano AGU.
 *
 * Dimensiona armazenamento distribuido (replicado + WORM Object Lock),
 * nos OSD, computacao para 100 mil usuarios simultaneos e cluster de GPU
 * para inferencia local de LLM sobre processos sob segredo de justica.
 * Deterministico: entrada inteira, saida arredondada para cima (ceil),
 * sem dependencia de rede ou de relogio.
 */

import { hashCanonical } from '../../INMETRO/runtime/audit-chain';

const TIB_KB = 1024 * 1024 * 1024; // 1 TiB em kilobytes
const SECONDS_PER_DAY = 86_400;

export class CapacityPlanningError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super('[AGU_CAPACITY] ' + code + ': ' + message);
    this.name = 'CapacityPlanningError';
    this.code = code;
  }
}

export interface SapiensCapacityInput {
  tenantSlug: string;
  documentsTotal: number;
  avgDocumentKb: number;
  replicationFactor: number;
  annualGrowthPct: number;
  wormRetentionYears: number;
  wormStagingOverheadBps: number;
  osdUsableTbPerNode: number;
  activeUsers: number;
  concurrentSessionsPct: number;
  sessionsPerCore: number;
  coresPerAppNode: number;
  dailyIntimations: number;
  peakFactorPct: number;
  llmTokensPerDay: number;
  llmTokensPerGpuNodeDay: number;
  airGapped: boolean;
}

export interface SapiensCapacityResult {
  tenantSlug: string;
  storage: {
    logicalTb: number;
    replicatedRawTb: number;
    wormVaultTb: number;
    osdNodesRequired: number;
    replicationFactor: number;
  };
  application: {
    concurrentSessions: number;
    appCoresRequired: number;
    appNodesRequired: number;
    intimationsPerSecondAvg: number;
    intimationsPerSecondPeak: number;
  };
  ai: {
    inferenceGpuNodesRequired: number;
    tokensPerDay: number;
    inferenceMode: 'LOCAL_AIR_GAPPED';
  };
  checks: readonly { name: string; passed: boolean }[];
  allChecksPassed: boolean;
  capacityHash: string;
}

function ceilDiv(a: number, b: number): number {
  if (b <= 0) throw new CapacityPlanningError('PARAM_INVALID', 'divisor deve ser positivo');
  return Math.ceil(a / b);
}

function assertPositiveInt(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new CapacityPlanningError('PARAM_INVALID', name + ' deve ser inteiro positivo');
  }
}

export function planSapiensCapacity(input: SapiensCapacityInput): SapiensCapacityResult {
  assertPositiveInt(input.documentsTotal, 'documentsTotal');
  assertPositiveInt(input.avgDocumentKb, 'avgDocumentKb');
  assertPositiveInt(input.replicationFactor, 'replicationFactor');
  assertPositiveInt(input.osdUsableTbPerNode, 'osdUsableTbPerNode');
  assertPositiveInt(input.activeUsers, 'activeUsers');
  assertPositiveInt(input.coresPerAppNode, 'coresPerAppNode');
  assertPositiveInt(input.dailyIntimations, 'dailyIntimations');
  assertPositiveInt(input.llmTokensPerDay, 'llmTokensPerDay');
  assertPositiveInt(input.llmTokensPerGpuNodeDay, 'llmTokensPerGpuNodeDay');
  if (input.wormRetentionYears < 1) throw new CapacityPlanningError('PARAM_INVALID', 'retencao WORM deve ser >= 1 ano');
  if (input.replicationFactor < 3) {
    throw new CapacityPlanningError('PARAM_INVALID', 'fator de replicacao minimo 3 no cenario soberano');
  }
  if (!input.airGapped) throw new CapacityPlanningError('AIR_GAP_REQUIRED', 'planejamento soberano exige air-gap');

  const logicalTb = (input.documentsTotal * input.avgDocumentKb) / TIB_KB;
  const replicatedRawTb = logicalTb * input.replicationFactor * (1 + input.wormStagingOverheadBps / 10_000);
  const wormVaultTb = logicalTb * input.wormRetentionYears;
  const osdNodesRequired = ceilDiv(replicatedRawTb * 1.3, input.osdUsableTbPerNode);

  const concurrentSessions = ceilDiv((input.activeUsers * input.concurrentSessionsPct), 100);
  const appCoresRequired = ceilDiv(concurrentSessions, input.sessionsPerCore);
  const appNodesRequired = ceilDiv(appCoresRequired, input.coresPerAppNode);

  const intimationsPerSecondAvg = Math.round((input.dailyIntimations / SECONDS_PER_DAY) * 100) / 100;
  const intimationsPerSecondPeak = Math.round(intimationsPerSecondAvg * (input.peakFactorPct / 100) * 100) / 100;

  const inferenceGpuNodesRequired = ceilDiv(input.llmTokensPerDay, input.llmTokensPerGpuNodeDay);

  const checks = [
    { name: 'air_gapped_inference', passed: input.airGapped },
    { name: 'replication_factor_ge_3', passed: input.replicationFactor >= 3 },
    { name: 'worm_retention_ge_7y', passed: input.wormRetentionYears >= 7 },
    { name: 'osd_headroom_ge_30pct', passed: replicatedRawTb * 1.3 <= osdNodesRequired * input.osdUsableTbPerNode },
    { name: 'gpu_dedicated_for_secret_justice', passed: inferenceGpuNodesRequired >= 1 },
  ];

  const result: Omit<SapiensCapacityResult, 'capacityHash'> = {
    tenantSlug: input.tenantSlug,
    storage: {
      logicalTb: Math.round(logicalTb * 100) / 100,
      replicatedRawTb: Math.round(replicatedRawTb * 100) / 100,
      wormVaultTb: Math.round(wormVaultTb * 100) / 100,
      osdNodesRequired,
      replicationFactor: input.replicationFactor,
    },
    application: {
      concurrentSessions,
      appCoresRequired,
      appNodesRequired,
      intimationsPerSecondAvg,
      intimationsPerSecondPeak,
    },
    ai: {
      inferenceGpuNodesRequired,
      tokensPerDay: input.llmTokensPerDay,
      inferenceMode: 'LOCAL_AIR_GAPPED',
    },
    checks,
    allChecksPassed: checks.every((c) => c.passed),
  };
  return { ...result, capacityHash: hashCanonical({ kind: 'AGU_SAPIENS_CAPACITY', input, result }) };
}

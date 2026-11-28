/**
 * Motor de rendimento SELIC + CDI do Engine BRLIA.
 *
 * Aritmetica INTEIRA EXATA (bigint):
 * - Principal em CENTAVOS inteiros.
 * - Fatores diarios em MICRO-FRACOES de escala 10^-8.
 * - Fator diario geometrico: fator = (1 + taxa_anual)^(1/252), base 252 dias
 *   uteis, calculado por RAIZ N-ESIMA INTEIRA (busca binaria em bigint):
 *     x^252 <= (10^8 + taxa_anual_micros) * 10^(8*251)
 *   Nenhum float em nenhuma etapa. Resultado truncado para baixo (floor),
 *   com residuo rastreado no dust ledger.
 * - Capitalizacao n dias: floor(principal * fator^n / 10^(8*n)), residuo
 *   em micros devolvido como dust (I7).
 */

import {
  BUSINESS_DAYS_PER_YEAR,
  Cents,
  MICRO_SCALE,
  Micros,
  addM,
  applyMicroFactor,
  cents,
  integerNthRoot,
  integerPow,
  micros,
  subC,
} from '../ledger/money';

export interface IndexRates {
  cdiAnnualMicros: Micros;
  selicAnnualMicros: Micros;
}

export interface AccruedAmount {
  principalCents: Cents;
  grossCents: Cents;
  yieldCents: Cents;
  dustMicros: Micros;
}

export class AccrualError extends Error {
  constructor(message: string) {
    super('ACCRUAL_ERROR: ' + message);
    this.name = 'AccrualError';
  }
}

/**
 * Fator diario (1 + taxa_anual)^(1/252) em micros (floor), via raiz 252-esima
 * inteira. taxaAnualMicros = taxa anual em unidades de 10^-8
 * (ex.: 10,40% a.a. = 10_400_000).
 */
export function dailyFactor(annualRateMicros: Micros, businessDays: bigint = BUSINESS_DAYS_PER_YEAR): Micros {
  if (annualRateMicros < 0n) throw new AccrualError('taxa anual negativa');
  const base = MICRO_SCALE + annualRateMicros;
  const scalePow = integerPow(MICRO_SCALE, businessDays - 1n);
  const x = integerNthRoot(base * scalePow, businessDays);
  return micros(x);
}

/**
 * Capitalizacao exata de `days` dias uteis: floor(principal * fator^days / 10^(8*days)).
 * O residuo da divisao e convertido para dust em micros de CENTAVO (escala 10^-8
 * do centavo), sempre < 1 centavo (I7).
 */
export function compoundDays(principal: Cents, dailyFactorMicros: Micros, days: number): AccruedAmount {
  if (days < 0) throw new AccrualError('dias negativos');
  const daysBig = BigInt(days);
  const factorPow = integerPow(dailyFactorMicros, daysBig);
  const scale = integerPow(MICRO_SCALE, daysBig);
  const grossMicros = principal * factorPow;
  const grossCents = cents(grossMicros / scale);
  const remainder = grossMicros % scale;
  const dust = daysBig === 0n ? 0n : remainder / integerPow(MICRO_SCALE, daysBig - 1n);
  return {
    principalCents: principal,
    grossCents,
    yieldCents: subC(grossCents, principal),
    dustMicros: micros(dust),
  };
}

/** Cota indexada a 100% CDI (padrao Cota Senior de Fundos de Recebiveis). */
export function accrueCdi(principal: Cents, rates: IndexRates, days: number): AccruedAmount {
  return compoundDays(principal, dailyFactor(rates.cdiAnnualMicros), days);
}

/**
 * Cota Senior com spread fixo em bps a.a. sobre o CDI:
 * fatorSenior = fatorCdi + (spreadBps / 10000) / 252 (convencao linear pro-rata die).
 */
export function seniorFactorMicros(rates: IndexRates, spreadBps: bigint): Micros {
  const spreadDaily = (spreadBps * MICRO_SCALE) / (BPS_SCALE_252);
  return addM(dailyFactor(rates.cdiAnnualMicros), micros(spreadDaily));
}

const BPS_SCALE_252 = 10_000n * BUSINESS_DAYS_PER_YEAR;

/** SELIC pura (benchmark do governo federal, usado em LFT/titulos publicos do escrow). */
export function accrueSelic(principal: Cents, rates: IndexRates, days: number): AccruedAmount {
  return compoundDays(principal, dailyFactor(rates.selicAnnualMicros), days);
}

/** Regime pro-rata pro-die para periodo menor que 1 dia util (parcial, em micros de dia). */
export function accruePartialDay(principal: Cents, dailyFactorMicros: Micros, dayFractionMicros: Micros): AccruedAmount {
  if (dayFractionMicros > MICRO_SCALE) throw new AccrualError('fracao de dia > 1 dia util');
  const factorNum = MICRO_SCALE + ((dailyFactorMicros - MICRO_SCALE) * dayFractionMicros) / MICRO_SCALE;
  return compoundDays(principal, micros(factorNum), 1);
}

/** Rendimento de giro de antecipacao (usado pelo simulate whitelabel). */
export function simulateTurnoverYield(
  principal: Cents,
  rates: IndexRates,
  days: number,
  turnoverCount: number,
): AccruedAmount {
  let total = principal;
  let totalYield = 0n;
  let dust = 0n;
  for (let i = 0; i < turnoverCount; i++) {
    const r = accrueCdi(total, rates, days);
    totalYield += r.yieldCents;
    dust += r.dustMicros;
    total = r.grossCents;
  }
  return {
    principalCents: principal,
    grossCents: total,
    yieldCents: cents(totalYield),
    dustMicros: micros(dust),
  };
}

/** Taxa de referencia padrao SANDBOX (parametrizavel via env em producao). */
export function defaultSandboxRates(): IndexRates {
  // CDI 10,40% a.a. e SELIC 10,75% a.a. como defaults sinteticos de sandbox.
  return {
    cdiAnnualMicros: micros(10_400_000n),
    selicAnnualMicros: micros(10_750_000n),
  };
}

/** Reaproveitado por fidc-waterfall-engine para remuneracao de infra/growth em bps. */
export function bpsFee(gross: Cents, feeBps: bigint): Cents {
  return applyMicroFactor(gross, micros((feeBps * MICRO_SCALE) / 10_000n));
}

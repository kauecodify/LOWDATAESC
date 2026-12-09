export interface Allocation {
  id: string;
  cents: number;
}

export interface BpWeight {
  id: string;
  bp: number;
}

export const TOTAL_BPS = 10000;

/**
 * Metodo do maior resto (largest remainder) em aritmetica inteira de centavos.
 * Mesmo contrato de dividapublica/src/split-engine.ts: a soma das alocacoes
 * e sempre exatamente igual a totalCents, sem perda de centavo.
 */
export function allocateByBp(totalCents: number, weights: BpWeight[]): Allocation[] {
  if (!Number.isInteger(totalCents) || totalCents < 0) {
    throw new Error('[MONEY_INVALID] totalCents deve ser inteiro nao negativo');
  }
  const totalBp = weights.reduce((s, w) => s + w.bp, 0);
  if (!Number.isInteger(totalBp) || totalBp < 0) {
    throw new Error('[MONEY_INVALID] pesos bp devem ser inteiros nao negativos');
  }
  if (totalBp === 0) {
    return weights.map((w) => ({ id: w.id, cents: 0 }));
  }
  const floored = weights.map((w) => {
    const exact = (totalCents * w.bp) / totalBp;
    const cents = Math.floor(exact);
    return { id: w.id, cents, frac: exact - cents };
  });
  let remainder = totalCents - floored.reduce((s, r) => s + r.cents, 0);
  floored.sort((a, b) => b.frac - a.frac || a.id.localeCompare(b.id));
  let i = 0;
  while (remainder > 0) {
    floored[i % floored.length].cents += 1;
    remainder -= 1;
    i += 1;
  }
  return floored.map((r) => ({ id: r.id, cents: r.cents }));
}

export function parseBRL(str: string): number {
  const clean = str.replace(/[^\d,.-]/g, '').replace(/\./g, '').replace(',', '.');
  const n = parseFloat(clean);
  return Number.isNaN(n) ? 0 : Math.round(n * 100);
}

export function fmtBRL(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const intPart = Math.floor(abs / 100);
  const fracPart = String(abs % 100).padStart(2, '0');
  const grouped = String(intPart).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return sign + 'R$ ' + grouped + ',' + fracPart;
}

export function fmtBp(bp: number): string {
  return (bp / 100).toFixed(2) + '%';
}

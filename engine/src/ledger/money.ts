/**
 * Aritmetica monetaria do Engine BRLIA em aritmetica inteira EXATA.
 *
 * REGRA FUNDAMENTAL: ponto flutuante (number/float) e PROIBIDO para valores
 * monetarios e fatores de rendimento. Todo valor monetario e um bigint em
 * CENTAVOS inteiros; todo fator (SELIC/CDI diarios, spreads, fracoes) e um
 * bigint em MICRO-FRACOES de escala 10^-8 (1 centavo = 10^8 micros).
 *
 * Compativel com o padrao ja estabelecido em dividapublica/src/money.ts
 * (conservacao I1-I3, dust explicito), aqui com bigint conforme o requisito
 * do engine de tesouraria em atacado.
 */

export type Cents = bigint & { readonly __brand: 'Cents' };
export type Micros = bigint & { readonly __brand: 'Micros' };

export const MICRO_SCALE = 100_000_000n; // 10^8 micros = 1 centavo
export const BPS_SCALE = 10_000n; // 10.000 bps = 100%
export const BUSINESS_DAYS_PER_YEAR = 252n;

export class MoneyError extends Error {
  constructor(message: string) {
    super('MONEY_ERROR: ' + message);
    this.name = 'MoneyError';
  }
}

export function cents(v: bigint | number): Cents {
  const b = typeof v === 'number' ? BigInt(Math.trunc(v)) : v;
  if (b < 0n) throw new MoneyError('valor monetario negativo: ' + b.toString());
  if (b > 9_999_999_999_999_999_999n) throw new MoneyError('overflow monetario: ' + b.toString());
  return b as Cents;
}

export function micros(v: bigint | number): Micros {
  const b = typeof v === 'number' ? BigInt(Math.trunc(v)) : v;
  if (b < 0n) throw new MoneyError('micro-fracao negativa: ' + b.toString());
  return b as Micros;
}

export function addC(a: Cents, b: Cents): Cents {
  return cents(a + b);
}

export function subC(a: Cents, b: Cents): Cents {
  if (b > a) throw new MoneyError('saldo insuficiente: ' + a.toString() + ' < ' + b.toString());
  return cents(a - b);
}

export function addM(a: Micros, b: Micros): Micros {
  return micros(a + b);
}

export function subM(a: Micros, b: Micros): Micros {
  if (b > a) throw new MoneyError('micro-fracao insuficiente: ' + a.toString() + ' < ' + b.toString());
  return micros(a - b);
}

/** floor(a * b / d) exato em bigint, sem float. */
export function mulDivFloor(a: bigint, b: bigint, d: bigint): bigint {
  if (d <= 0n) throw new MoneyError('divisor deve ser positivo: ' + d.toString());
  return (a * b) / d;
}

/** floor(a * bps / 10000) em centavos. */
export function bpsOf(a: Cents, bps: bigint): Cents {
  return cents(mulDivFloor(a, bps, BPS_SCALE));
}

/** Aplica fator em micros sobre principal em centavos: floor(principal * fator / 10^8). */
export function applyMicroFactor(principal: Cents, factor: Micros): Cents {
  return cents(mulDivFloor(principal, factor, MICRO_SCALE));
}

/** Pow inteiro exato (base^exp) para bigint nao negativos. */
export function integerPow(base: bigint, exp: bigint): bigint {
  if (exp < 0n) throw new MoneyError('expoente negativo');
  let result = 1n;
  let b = base;
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result *= b;
    b *= b;
    e >>= 1n;
  }
  return result;
}

/** Raiz n-esima inteira por busca binaria: maior x com x^n <= v. */
export function integerNthRoot(v: bigint, n: bigint): bigint {
  if (v < 0n) throw new MoneyError('radicando negativo');
  if (n <= 0n) throw new MoneyError('indice deve ser positivo');
  if (v < 2n) return v;
  // Limites apertados via bit-length: x^n <= v implica 2^((bits(v)-1)/n) <= x.
  const bits = BigInt(v.toString(2).length);
  let low = 1n;
  let high = 1n << (bits / n + 2n);
  while (low <= high) {
    const mid = (low + high) >> 1n;
    const p = integerPow(mid, n);
    if (p === v) return mid;
    if (p < v) low = mid + 1n;
    else high = mid - 1n;
  }
  return high;
}

/** Converte micros de dust (escala 10^-8 do centavo) em centavos inteiros creditaveis. */
export function dustToCents(dust: Micros): Cents {
  return cents(dust / MICRO_SCALE);
}

/** Residuo em micros apos conversao de dust para centavos. */
export function dustRemainderMicros(dust: Micros): Micros {
  return micros(dust % MICRO_SCALE);
}
